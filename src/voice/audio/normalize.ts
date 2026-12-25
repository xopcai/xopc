import { spawn } from 'node:child_process';
import { mkdtemp, open, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runProcess } from '../../process/run-process.js';
import {
  decodeWavToMonoFloat32,
  type DecodedPcmAudio,
  UnsupportedWavEncodingError,
} from './wav.js';

const TARGET_SAMPLE_RATE = 16_000;
const MAX_DECODED_DURATION_SECONDS = 15 * 60;
const MAX_DECODED_BYTES = TARGET_SAMPLE_RATE * 4 * MAX_DECODED_DURATION_SECONDS;
const MAX_SEGMENTED_DURATION_SECONDS = 30 * 60;
const LOCAL_AUDIO_INPUT_OPTIONS = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'wav,matroska,webm,ogg,mp3,mov'];

export type AudioFormat = 'wav' | 'webm' | 'ogg' | 'mp3' | 'mp4' | 'unknown';

export class AudioNormalizationError extends Error {
  readonly code = 'unsupported_audio_codec';

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AudioNormalizationError';
  }
}

export interface AudioDecoderStatus {
  available: boolean;
  command: string;
  error?: string;
}

function ffmpegCommand(): string {
  return process.env.XOPC_FFMPEG_PATH?.trim() || 'ffmpeg';
}

function ffprobeCommand(): string {
  const explicit = process.env.XOPC_FFPROBE_PATH?.trim();
  if (explicit) return explicit;
  const ffmpeg = process.env.XOPC_FFMPEG_PATH?.trim();
  if (ffmpeg && ffmpeg.endsWith('ffmpeg')) return `${ffmpeg.slice(0, -6)}ffprobe`;
  return 'ffprobe';
}

/** Fast local energy check to skip pure silence/floor-noise chunks before calling STT. */
export function isMostlySilentPcm(
  samples: Float32Array,
  rmsThreshold = 0.0035,
  peakThreshold = 0.015,
): boolean {
  if (samples.length === 0) return true;
  let sumSq = 0;
  let peak = 0;
  // Stride by 2 for 16kHz audio — cuts CPU in half with negligible energy error.
  const stride = samples.length > 32_000 ? 2 : 1;
  let count = 0;
  for (let i = 0; i < samples.length; i += stride) {
    const value = samples[i]!;
    const abs = value < 0 ? -value : value;
    if (abs > peak) peak = abs;
    sumSq += value * value;
    count += 1;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, count));
  return rms < rmsThreshold && peak < peakThreshold;
}

async function readNativePcmWavInfo(filePath: string): Promise<{ header: Buffer; dataBytes: number; durationMs: number } | undefined> {
  const file = await open(filePath, 'r');
  try {
    const header = Buffer.alloc(44);
    if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length
      || header.toString('ascii', 0, 4) !== 'RIFF'
      || header.toString('ascii', 8, 12) !== 'WAVE'
      || header.toString('ascii', 12, 16) !== 'fmt '
      || header.readUInt32LE(16) !== 16
      || header.readUInt16LE(20) !== 1
      || header.readUInt16LE(22) !== 1
      || header.readUInt32LE(24) !== TARGET_SAMPLE_RATE
      || header.readUInt16LE(34) !== 16
      || header.toString('ascii', 36, 40) !== 'data') return undefined;
    const dataBytes = header.readUInt32LE(40);
    const fileSize = (await file.stat()).size;
    if (!dataBytes || dataBytes % 2 !== 0 || fileSize !== dataBytes + 44) return undefined;
    return { header, dataBytes, durationMs: (dataBytes / (TARGET_SAMPLE_RATE * 2)) * 1_000 };
  } finally {
    await file.close();
  }
}

/**
 * Fast metadata-only duration probe (WAV header or ffprobe) to avoid full-file FFmpeg
 * decoding just to verify duration. Returns undefined when container lacks duration metadata.
 */
export async function probeAudioDurationMs(
  filePath: string,
  signal?: AbortSignal,
): Promise<number | undefined> {
  signal?.throwIfAborted();
  const native = await readNativePcmWavInfo(filePath).catch(() => undefined);
  if (native) return Math.round(native.durationMs);

  const result = await runProcess({
    program: ffprobeCommand(),
    args: [
      '-v', 'error',
      '-show_entries', 'format=duration:stream=codec_type,duration',
      '-of', 'json',
      filePath,
    ],
    timeoutMs: 10_000,
    maxOutputBytes: 65_536,
    signal,
  }).catch(() => undefined);
  if (!result || result.exitCode !== 0 || result.timedOut || result.aborted) return undefined;
  try {
    const parsed = JSON.parse(result.stdout) as {
      format?: { duration?: string | number };
      streams?: Array<{ codec_type?: string; duration?: string | number }>;
    };
    const audioStream = parsed.streams?.find((stream) => stream.codec_type === 'audio');
    if (!audioStream) return undefined;
    const raw = audioStream.duration ?? parsed.format?.duration;
    const seconds = Number(raw);
    if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
    return Math.round(seconds * 1_000);
  } catch {
    return undefined;
  }
}

/** Extract a specific [startMs, endMs] window directly to a 16kHz mono PCM16 WAV buffer. */
export async function extractAudioWindowToWav(input: {
  filePath: string;
  startMs: number;
  endMs: number;
  signal?: AbortSignal;
}): Promise<Buffer> {
  const startMs = Math.max(0, input.startMs);
  const durationMs = Math.max(0, input.endMs - startMs);
  if (durationMs <= 0) return Buffer.alloc(0);

  const native = await readNativePcmWavInfo(input.filePath).catch(() => undefined);
  if (native) {
    const startByte = Math.min(native.dataBytes, Math.floor((startMs / 1_000) * TARGET_SAMPLE_RATE) * 2);
    const endByte = Math.min(native.dataBytes, Math.ceil((input.endMs / 1_000) * TARGET_SAMPLE_RATE) * 2);
    const bytes = Math.max(0, endByte - startByte);
    if (bytes === 0) return Buffer.alloc(0);
    const segment = Buffer.allocUnsafe(44 + bytes);
    native.header.copy(segment, 0);
    segment.writeUInt32LE(bytes + 36, 4);
    segment.writeUInt32LE(bytes, 40);
    const file = await open(input.filePath, 'r');
    try {
      let read = 0;
      while (read < bytes) {
        input.signal?.throwIfAborted();
        const result = await file.read(segment, 44 + read, bytes - read, 44 + startByte + read);
        if (!result.bytesRead) break;
        read += result.bytesRead;
      }
      if (read < bytes) {
        segment.writeUInt32LE(read + 36, 4);
        segment.writeUInt32LE(read, 40);
        return segment.subarray(0, 44 + read);
      }
      return segment;
    } finally {
      await file.close();
    }
  }

  return runFfmpeg([
    ...LOCAL_AUDIO_INPUT_OPTIONS,
    '-ss', (startMs / 1_000).toFixed(3),
    '-i', input.filePath,
    '-t', (durationMs / 1_000).toFixed(3),
    '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(TARGET_SAMPLE_RATE),
    '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1',
  ], { signal: input.signal });
}

function concatTwoPcm16Wavs(first: Buffer, second: Buffer): Buffer {
  if (first.length <= 44) return second;
  if (second.length <= 44) return first;
  const firstData = first.subarray(44);
  const secondData = second.subarray(44);
  const totalDataBytes = firstData.length + secondData.length;
  const combined = Buffer.allocUnsafe(44 + totalDataBytes);
  first.copy(combined, 0, 0, 44);
  combined.writeUInt32LE(totalDataBytes + 36, 4);
  combined.writeUInt32LE(totalDataBytes, 40);
  firstData.copy(combined, 44);
  secondData.copy(combined, 44 + firstData.length);
  return combined;
}

/** Reports whether compressed browser/mobile recordings can be decoded on this host. */
export async function getAudioDecoderStatus(signal?: AbortSignal): Promise<AudioDecoderStatus> {
  const command = ffmpegCommand();
  const result = await runProcess({ program: command, args: ['-version'], timeoutMs: 5_000, maxOutputBytes: 2_048, signal });
  if (result.exitCode === 0 && !result.timedOut && !result.aborted) return { available: true, command };

  const cause = result.timedOut ? 'decoder startup timed out'
    : result.stderr.trim() || `decoder exited with ${result.signal ?? `status ${String(result.exitCode)}`}`;
  return {
    available: false,
    command,
    error: `Audio decoder is unavailable (${command}): ${cause}. Install ffmpeg or set XOPC_FFMPEG_PATH.`,
  };
}

export function detectAudioFormat(buffer: Buffer): AudioFormat {
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'webm';
  if (buffer.length >= 4 && buffer.toString('ascii', 0, 4) === 'OggS') return 'ogg';
  if (buffer.length >= 3 && buffer.toString('ascii', 0, 3) === 'ID3') return 'mp3';
  if (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1]! & 0xe0) === 0xe0) return 'mp3';
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp') return 'mp4';
  return 'unknown';
}

function runFfmpeg(
  args: string[],
  options: { input?: Buffer; signal?: AbortSignal; maxOutputBytes?: number } = {},
): Promise<Buffer> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const command = ffmpegCommand();
    const child = spawn(command, ['-hide_banner', '-loglevel', 'error', ...args], {
      stdio: [options.input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    let errorBytes = 0;
    let settled = false;
    let terminationError: Error | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(Buffer.concat(stdout));
    };
    const terminate = (error: Error) => {
      if (terminationError || settled) return;
      terminationError = error;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2_000);
      killTimer.unref();
    };
    const abort = () => terminate(new AudioNormalizationError('Audio decoding was cancelled'));
    options.signal?.addEventListener('abort', abort, { once: true });
    child.stdout?.on('data', (chunk: Buffer) => {
      if (terminationError) return;
      outputBytes += chunk.length;
      if (options.maxOutputBytes != null && outputBytes > options.maxOutputBytes) {
        terminate(new AudioNormalizationError('Decoded audio exceeds the supported duration'));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (errorBytes >= 8_192) return;
      const bounded = chunk.subarray(0, 8_192 - errorBytes);
      stderr.push(bounded);
      errorBytes += bounded.length;
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      const message = error.code === 'ENOENT'
        ? `Audio decoder is unavailable (${command}); install ffmpeg or set XOPC_FFMPEG_PATH to transcribe this format`
        : `Audio decoder failed to start: ${error.message}`;
      finish(new AudioNormalizationError(message, { cause: error }));
    });
    child.once('close', (code) => {
      if (settled) return;
      if (terminationError) { finish(terminationError); return; }
      if (code === 0) finish();
      else {
        const detail = Buffer.concat(stderr).toString('utf8').trim();
        finish(new AudioNormalizationError(detail || `Unsupported or corrupt audio (decoder exit ${code})`));
      }
    });
    if (options.input && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.input);
    }
  });
}

export async function decodeAudioToMonoFloat32(input: {
  buffer: Buffer;
  signal?: AbortSignal;
}): Promise<DecodedPcmAudio> {
  if (detectAudioFormat(input.buffer) === 'wav') {
    try {
      const decoded = decodeWavToMonoFloat32(input.buffer);
      if (decoded.durationSeconds > MAX_DECODED_DURATION_SECONDS) {
        throw new AudioNormalizationError('Decoded audio exceeds the supported duration');
      }
      return decoded;
    } catch (error) {
      if (!(error instanceof UnsupportedWavEncodingError)) throw error;
    }
  }
  const bytes = await runFfmpeg([
    ...LOCAL_AUDIO_INPUT_OPTIONS,
    '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(TARGET_SAMPLE_RATE),
    '-f', 'f32le', 'pipe:1',
  ], { input: input.buffer, signal: input.signal, maxOutputBytes: MAX_DECODED_BYTES });
  if (bytes.length === 0 || bytes.length % 4 !== 0) {
    throw new AudioNormalizationError('Audio decoder produced no usable samples');
  }
  const copied = Uint8Array.from(bytes);
  const samples = new Float32Array(copied.buffer);
  return {
    samples,
    sampleRate: TARGET_SAMPLE_RATE,
    durationSeconds: samples.length / TARGET_SAMPLE_RATE,
  };
}

/** Decodes a recording into bounded PCM WAV files and removes all temporary files afterwards. */
export async function forEachNormalizedAudioSegment(
  input: {
    filePath: string;
    segmentSeconds?: number;
    mergeShortTailSeconds?: number;
    maxDurationSeconds?: number;
    signal?: AbortSignal;
  },
  consume: (buffer: Buffer, index: number) => Promise<void>,
): Promise<number> {
  const segmentSeconds = input.segmentSeconds ?? 20;
  const mergeShortTailSeconds = input.mergeShortTailSeconds ?? 0;
  const maxDurationSeconds = input.maxDurationSeconds ?? MAX_SEGMENTED_DURATION_SECONDS;
  if (!Number.isFinite(segmentSeconds) || segmentSeconds <= 0) {
    throw new AudioNormalizationError('Audio segment duration must be positive');
  }
  if (!Number.isFinite(maxDurationSeconds) || maxDurationSeconds <= 0) {
    throw new AudioNormalizationError('Maximum audio duration must be positive');
  }
  const nativeCount = await forEachNativePcmWavSegment(
    input,
    segmentSeconds,
    mergeShortTailSeconds,
    maxDurationSeconds,
    consume,
  );
  if (nativeCount !== undefined) return nativeCount;
  const directory = await mkdtemp(join(tmpdir(), 'xopc-audio-'));
  const outputPattern = join(directory, 'segment-%05d.wav');
  try {
    await runFfmpeg([
      ...LOCAL_AUDIO_INPUT_OPTIONS,
      '-i', input.filePath, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(TARGET_SAMPLE_RATE),
      '-t', String(maxDurationSeconds + segmentSeconds),
      '-c:a', 'pcm_s16le', '-f', 'segment', '-segment_time', String(segmentSeconds),
      '-reset_timestamps', '1', outputPattern,
    ], { signal: input.signal });
    const files = (await readdir(directory)).filter((name) => name.endsWith('.wav')).sort();
    if (files.length === 0) throw new AudioNormalizationError('Audio decoder produced no segments');
    let decodedDurationSeconds = 0;
    let lastDurationSeconds = 0;
    for (const file of files) {
      input.signal?.throwIfAborted();
      const decoded = decodeWavToMonoFloat32(await readFile(join(directory, file)));
      lastDurationSeconds = decoded.durationSeconds;
      decodedDurationSeconds += decoded.durationSeconds;
      if (decodedDurationSeconds > maxDurationSeconds + 0.05) {
        throw new AudioNormalizationError(
          `Decoded audio exceeds the ${Math.round(maxDurationSeconds)} second limit`,
        );
      }
    }
    const shouldMergeTail =
      mergeShortTailSeconds > 0
      && files.length >= 2
      && lastDurationSeconds < mergeShortTailSeconds;
    const emitCount = shouldMergeTail ? files.length - 1 : files.length;
    for (let index = 0; index < emitCount; index += 1) {
      input.signal?.throwIfAborted();
      let buf: Buffer = await readFile(join(directory, files[index]!));
      if (shouldMergeTail && index === emitCount - 1) {
        const tailBuf: Buffer = await readFile(join(directory, files[files.length - 1]!));
        buf = concatTwoPcm16Wavs(buf, tailBuf);
      }
      await consume(buf, index);
    }
    return emitCount;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function forEachNativePcmWavSegment(
  input: { filePath: string; signal?: AbortSignal },
  segmentSeconds: number,
  mergeShortTailSeconds: number,
  maxDurationSeconds: number,
  consume: (buffer: Buffer, index: number) => Promise<void>,
): Promise<number | undefined> {
  const file = await open(input.filePath, 'r');
  try {
    const header = Buffer.alloc(44);
    if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length
      || header.toString('ascii', 0, 4) !== 'RIFF'
      || header.toString('ascii', 8, 12) !== 'WAVE'
      || header.toString('ascii', 12, 16) !== 'fmt '
      || header.readUInt32LE(16) !== 16
      || header.readUInt16LE(20) !== 1
      || header.readUInt16LE(22) !== 1
      || header.readUInt32LE(24) !== TARGET_SAMPLE_RATE
      || header.readUInt16LE(34) !== 16
      || header.toString('ascii', 36, 40) !== 'data') return undefined;
    const dataBytes = header.readUInt32LE(40);
    const fileSize = (await file.stat()).size;
    if (!dataBytes || dataBytes % 2 !== 0 || fileSize !== dataBytes + 44) return undefined;
    if (dataBytes / (TARGET_SAMPLE_RATE * 2) > maxDurationSeconds + 0.05) {
      throw new AudioNormalizationError(`Decoded audio exceeds the ${Math.round(maxDurationSeconds)} second limit`);
    }
    const segmentBytes = Math.max(2, Math.floor(Math.min(segmentSeconds, 120) * TARGET_SAMPLE_RATE) * 2);
    const mergeTailBytes = Math.max(0, Math.floor(mergeShortTailSeconds * TARGET_SAMPLE_RATE) * 2);
    let count = 0;
    let offset = 0;
    while (offset < dataBytes) {
      input.signal?.throwIfAborted();
      let bytes = Math.min(segmentBytes, dataBytes - offset);
      const remainingAfter = dataBytes - (offset + bytes);
      if (mergeTailBytes > 0 && remainingAfter > 0 && remainingAfter < mergeTailBytes) {
        bytes += remainingAfter;
      }
      const segment = Buffer.allocUnsafe(44 + bytes);
      header.copy(segment, 0);
      segment.writeUInt32LE(bytes + 36, 4);
      segment.writeUInt32LE(bytes, 40);
      let read = 0;
      while (read < bytes) {
        const result = await file.read(segment, 44 + read, bytes - read, 44 + offset + read);
        if (!result.bytesRead) throw new AudioNormalizationError('Recording ended before its WAV data was complete');
        read += result.bytesRead;
      }
      await consume(segment, count++);
      offset += bytes;
    }
    return count;
  } finally { await file.close(); }
}
