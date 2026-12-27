import type { ResolvedCompliancePolicy } from '../../compliance/profiles.js';

export interface AigcMorseCueOptions {
  /** Sample rate in Hz (default 24000, matching realtime PCM & TTS). */
  sampleRate?: number;
  /** Tone frequency in Hz (TC260 §8.2b: 600–1000Hz, recommended 800Hz). */
  frequencyHz?: number;
  /** Base short pulse unit t in ms (TC260 §8.2b: 100–150ms, default 120ms). */
  unitMs?: number;
  /** Target adjacent speech RMS in [0, 1] for level matching (default 0.18). */
  targetSpeechRms?: number;
  /** Relative A-weighted/RMS level offset vs speech in dB (TC260 §8.2b: -3dB..0dB, default -1.5dB). */
  relativeDb?: number;
  /** Raised-cosine edge fade in ms to prevent audible clicks (default 5ms). */
  fadeMs?: number;
  /** Trailing silence in ms between cue and speech onset (default 120ms). */
  trailingSilenceMs?: number;
}

/**
 * TC260 Intelligent Dialogue §8.2b rhythm structure:
 *   "A" = short (1t), gap (1t), long (3t)
 *   inter-letter gap = 3t
 *   "I" = short (1t), gap (1t), short (1t)
 * Total active Morse sequence = 11t.
 */
const MORSE_AI_SEGMENTS: ReadonlyArray<{ tone: boolean; units: number }> = [
  { tone: true, units: 1 },  // A dot
  { tone: false, units: 1 }, // intra-letter gap
  { tone: true, units: 3 },  // A dash
  { tone: false, units: 3 }, // inter-letter gap (A -> I)
  { tone: true, units: 1 },  // I dot
  { tone: false, units: 1 }, // intra-letter gap
  { tone: true, units: 1 },  // I dot
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Synthesize a mono PCM16LE buffer containing the TC260 §8.2b "AI" Morse rhythm cue.
 */
export function generateAigcMorseCuePcm16(options: AigcMorseCueOptions = {}): Buffer {
  const sampleRate = Math.max(8_000, Math.round(options.sampleRate ?? 24_000));
  const frequencyHz = clamp(options.frequencyHz ?? 800, 600, 1_000);
  const unitMs = clamp(options.unitMs ?? 120, 100, 150);
  const relativeDb = clamp(options.relativeDb ?? -1.5, -3, 0);
  const targetSpeechRms = clamp(options.targetSpeechRms ?? 0.18, 0.02, 0.6);
  const fadeMs = clamp(options.fadeMs ?? 5, 0, unitMs / 4);
  const trailingSilenceMs = Math.max(0, options.trailingSilenceMs ?? 0);

  // Sine wave peak amplitude = targetRms * sqrt(2) * 10^(relativeDb / 20).
  const targetCueRms = targetSpeechRms * Math.pow(10, relativeDb / 20);
  const peakAmplitude = Math.min(0.92, targetCueRms * Math.SQRT2);

  const unitSamples = Math.round((sampleRate * unitMs) / 1_000);
  const trailingSamples = Math.round((sampleRate * trailingSilenceMs) / 1_000);
  const fadeSamples = Math.round((sampleRate * fadeMs) / 1_000);

  const totalUnits = MORSE_AI_SEGMENTS.reduce((sum, seg) => sum + seg.units, 0);
  const totalSamples = totalUnits * unitSamples + trailingSamples;
  const pcm = Buffer.alloc(totalSamples * 2);

  let cursor = 0;
  for (const segment of MORSE_AI_SEGMENTS) {
    const length = segment.units * unitSamples;
    if (segment.tone) {
      const effectiveFade = Math.min(fadeSamples, Math.floor(length / 4));
      for (let i = 0; i < length; i += 1) {
        let env = 1;
        if (effectiveFade > 0 && i < effectiveFade) {
          env = 0.5 * (1 - Math.cos((Math.PI * i) / effectiveFade));
        } else if (effectiveFade > 0 && i >= length - effectiveFade) {
          const rem = length - 1 - i;
          env = 0.5 * (1 - Math.cos((Math.PI * rem) / effectiveFade));
        }
        const phase = (2 * Math.PI * frequencyHz * i) / sampleRate;
        const sample = Math.sin(phase) * peakAmplitude * env;
        const int16 = clamp(Math.round(sample * 32_767), -32_768, 32_767);
        pcm.writeInt16LE(int16, (cursor + i) * 2);
      }
    }
    cursor += length;
  }

  return pcm;
}

/**
 * Wrap PCM16LE samples in a standard RIFF WAVE header.
 */
export function encodePcm16ToWav(pcm16: Buffer, sampleRate: number, channels = 1): Buffer {
  const safeChannels = Math.max(1, Math.min(8, Math.round(channels)));
  const safeRate = Math.max(8_000, Math.round(sampleRate));
  const blockAlign = safeChannels * 2;
  const byteRate = safeRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 4, 'ascii');
  header.writeUInt32LE(36 + pcm16.length, 4);
  header.write('WAVE', 8, 4, 'ascii');
  header.write('fmt ', 12, 4, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(safeChannels, 22);
  header.writeUInt32LE(safeRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 4, 'ascii');
  header.writeUInt32LE(pcm16.length, 40);
  return Buffer.concat([header, pcm16]);
}

export function generateAigcMorseCueWav(options: AigcMorseCueOptions = {}): Buffer {
  const sampleRate = Math.max(8_000, Math.round(options.sampleRate ?? 24_000));
  return encodePcm16ToWav(generateAigcMorseCuePcm16({ ...options, sampleRate }), sampleRate, 1);
}

/**
 * Measure RMS of the first active speech window (ignoring leading near-silence)
 * so the prepended cue matches adjacent voice loudness within -3dB..0dB.
 */
export function measureLeadingSpeechRms(
  pcm16: Buffer,
  sampleRate: number,
  channels = 1,
  windowMs = 500,
): number {
  const frameBytes = Math.max(1, channels) * 2;
  const totalFrames = Math.floor(pcm16.length / frameBytes);
  if (totalFrames === 0) return 0.18;

  const silenceThreshold = 0.01;
  let activeStart = 0;
  for (let frame = 0; frame < totalFrames; frame += 1) {
    const val = Math.abs(pcm16.readInt16LE(frame * frameBytes) / 32_768);
    if (val >= silenceThreshold) {
      activeStart = frame;
      break;
    }
  }

  const windowFrames = Math.min(totalFrames - activeStart, Math.max(1, Math.round((sampleRate * windowMs) / 1_000)));
  let sumSq = 0;
  for (let i = 0; i < windowFrames; i += 1) {
    const frameOffset = (activeStart + i) * frameBytes;
    let mono = 0;
    for (let ch = 0; ch < channels; ch += 1) {
      mono += pcm16.readInt16LE(frameOffset + ch * 2) / 32_768;
    }
    mono /= channels;
    sumSq += mono * mono;
  }
  const rms = Math.sqrt(sumSq / windowFrames);
  return clamp(rms || 0.18, 0.02, 0.6);
}

/**
 * Create a PCM16LE cue configured from the active compliance policy, or return
 * null when audio-only Morse cue is not enabled.
 */
export function createAigcMorseCueForPolicy(
  policy: ResolvedCompliancePolicy,
  options?: { sampleRate?: number; targetSpeechRms?: number; trailingSilenceMs?: number },
): Buffer | null {
  if (policy.voice.audioOnlyCue !== 'morse-ai') return null;
  return generateAigcMorseCuePcm16({
    sampleRate: options?.sampleRate ?? 24_000,
    frequencyHz: policy.voice.audioCueFrequencyHz,
    unitMs: policy.voice.audioCueUnitMs,
    relativeDb: policy.voice.audioCueRelativeDb,
    targetSpeechRms: options?.targetSpeechRms,
    trailingSilenceMs: options?.trailingSilenceMs ?? 120,
  });
}

function expandMonoPcmToChannels(monoPcm: Buffer, channels: number): Buffer {
  if (channels <= 1) return monoPcm;
  const sampleCount = Math.floor(monoPcm.length / 2);
  const out = Buffer.alloc(sampleCount * channels * 2);
  for (let i = 0; i < sampleCount; i += 1) {
    const sample = monoPcm.readInt16LE(i * 2);
    for (let ch = 0; ch < channels; ch += 1) {
      out.writeInt16LE(sample, (i * channels + ch) * 2);
    }
  }
  return out;
}

/**
 * Prepend the policy-configured 800Hz "AI" Morse cue onto a PCM16 WAV buffer
 * (preserving sample rate and channel count, matching speech RMS level).
 * Non-PCM16 WAV buffers or policies with `audioOnlyCue !== 'morse-ai'` pass through untouched.
 */
export function prependAigcAudioCueToWav(
  wavBuffer: Buffer,
  policy: ResolvedCompliancePolicy,
): { buffer: Buffer; prepended: boolean } {
  if (policy.voice.audioOnlyCue !== 'morse-ai') {
    return { buffer: wavBuffer, prepended: false };
  }
  if (
    wavBuffer.length < 44
    || wavBuffer.toString('ascii', 0, 4) !== 'RIFF'
    || wavBuffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    return { buffer: wavBuffer, prepended: false };
  }

  let offset = 12;
  let fmt: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | undefined;
  let dataStart = -1;
  let dataLength = 0;
  const extraChunks: Buffer[] = [];

  while (offset + 8 <= wavBuffer.length) {
    const id = wavBuffer.toString('ascii', offset, offset + 4);
    const len = wavBuffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const bodyEnd = bodyStart + len;
    if (bodyEnd > wavBuffer.length) break;

    if (id === 'fmt ' && len >= 16) {
      fmt = {
        audioFormat: wavBuffer.readUInt16LE(bodyStart),
        channels: wavBuffer.readUInt16LE(bodyStart + 2),
        sampleRate: wavBuffer.readUInt32LE(bodyStart + 4),
        bitsPerSample: wavBuffer.readUInt16LE(bodyStart + 14),
      };
    } else if (id === 'data') {
      dataStart = bodyStart;
      dataLength = len;
    } else {
      const paddedEnd = Math.min(wavBuffer.length, bodyEnd + (len & 1));
      const slice = wavBuffer.subarray(offset, paddedEnd);
      extraChunks.push((len & 1) && bodyEnd === wavBuffer.length ? Buffer.concat([slice, Buffer.from([0])]) : slice);
    }
    offset = bodyEnd + (len & 1);
  }

  if (!fmt || fmt.audioFormat !== 1 || fmt.bitsPerSample !== 16 || dataStart < 0 || dataLength <= 0) {
    return { buffer: wavBuffer, prepended: false };
  }

  const speechPcm = wavBuffer.subarray(dataStart, dataStart + dataLength);
  const speechRms = measureLeadingSpeechRms(speechPcm, fmt.sampleRate, fmt.channels);
  const monoCue = createAigcMorseCueForPolicy(policy, {
    sampleRate: fmt.sampleRate,
    targetSpeechRms: speechRms,
    trailingSilenceMs: 120,
  });
  if (!monoCue) return { buffer: wavBuffer, prepended: false };

  const cuePcm = expandMonoPcmToChannels(monoCue, fmt.channels);
  const combinedPcm = Buffer.concat([cuePcm, speechPcm]);
  const baseWav = encodePcm16ToWav(combinedPcm, fmt.sampleRate, fmt.channels);
  if (extraChunks.length === 0) {
    return { buffer: baseWav, prepended: true };
  }

  // Re-attach preserved extra chunks (e.g. AIGC metadata chunk) and update RIFF size.
  const withExtra = Buffer.concat([baseWav, ...extraChunks]);
  withExtra.writeUInt32LE(withExtra.length - 8, 4);
  return { buffer: withExtra, prepended: true };
}
