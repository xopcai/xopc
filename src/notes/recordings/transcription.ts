import { readFile, stat } from 'node:fs/promises';
import type { NoteRecording, NoteRecordingSegment } from '@xopcai/gateway-contract';

import { MAX_NOTE_RECORDING_DURATION_SECONDS } from '../../gateway/chat-limits.js';
import { withRetry } from '../../infra/retry.js';
import { getModelCatalogStore } from '../../providers/model-catalog-store.js';
import { AudioNormalizationError, forEachNormalizedAudioSegment, isMostlySilentPcm } from '../../voice/audio/normalize.js';
import { decodeWavToMonoFloat32 } from '../../voice/audio/wav.js';
import { resolveSTTProviderChain, STTTranscriptionError, transcribe, type STTConfig } from '../../voice/stt/index.js';

type Failure = NonNullable<NoteRecording['transcriptionError']>;

export function transcriptionFailure(error: unknown): Failure {
  const message = error instanceof Error ? error.message : String(error);
  if (/request_too_large|too large|too long|duration limit|exceeds the .*second limit|\b413\b/i.test(message)) return 'limit';
  if (error instanceof AudioNormalizationError) return 'decoder';
  if (error instanceof Error && error.name === 'TimeoutError') return 'timeout';
  if (/unauthori[sz]ed|authorization|invalid.api.key|not configured|\b40[13]\b/i.test(message)) return 'configuration';
  if (error instanceof STTTranscriptionError) {
    if (error.reasonCode === 'not_configured') return 'configuration';
    if (error.reasonCode === 'unsupported_format') return 'decoder';
    if (error.reasonCode === 'no_speech') return 'no_speech';
    if (error.reasonCode === 'timeout') return 'timeout';
  }
  return 'provider';
}

export async function transcribeRecording(
  recording: NoteRecording,
  audio: { filePath: string; mimeType: string; fileName: string },
  config: STTConfig,
  signal: AbortSignal,
  onSegment: (segment: NoteRecordingSegment) => void,
): Promise<string | undefined> {
  const cloud = resolveSTTProviderChain(config).find(entry => entry.id === 'xopc-cloud');
  const limits = cloud && getModelCatalogStore().getSource('xopc-cloud')?.models.find(m => m.id === cloud.model)?.stt;
  const maxBytes = limits?.maxBytes || 10 * 1024 * 1024;
  const maxSeconds = limits?.maxDurationSeconds || 300;
  // Leave room for WAV headers and the decoder's packet boundary rounding.
  const segmentSeconds = Math.min(75, maxSeconds - 1, Math.floor(maxBytes / 32_000) - 1);
  let language = recording.language;
  const recognize = async (buffer: Buffer, mime: string, fileName: string) => {
    const result = await withRetry(() => {
      signal.throwIfAborted();
      const deadline = AbortSignal.timeout(config.timeoutMs ?? 60_000);
      return transcribe(buffer, config, { mime, fileName, language, signal: AbortSignal.any([signal, deadline]) });
    }, {
      attempts: 3, minDelayMs: 750, jitter: 0.15,
      shouldRetry: error => {
        if (signal.aborted) return false;
        const reason = transcriptionFailure(error);
        return reason === 'timeout' || (reason === 'provider'
          && /unavailable|timeout|timed out|network|fetch failed|ECONN|EAI_AGAIN|rate.limit|overload|\b(429|5\d\d)\b/i.test(String(error)));
      },
    });
    signal.throwIfAborted();
    language ||= result.language;
    return result.text.trim();
  };

  const { size } = await stat(audio.filePath);
  if (recording.durationMs > 0 && recording.durationMs < maxSeconds * 1000 && size < maxBytes && !recording.segments.length) {
    try {
      const text = await recognize(await readFile(audio.filePath, { signal }), audio.mimeType, audio.fileName);
      if (text) onSegment({ sequence: 0, startedAtMs: 0, endedAtMs: recording.durationMs, text });
      return language;
    } catch (err) {
      if (transcriptionFailure(err) !== 'limit') throw err;
    }
  }

  let elapsed = 0;
  await forEachNormalizedAudioSegment({
    filePath: audio.filePath, segmentSeconds, maxDurationSeconds: MAX_NOTE_RECORDING_DURATION_SECONDS, signal,
  }, async (buffer, sequence) => {
    const decoded = decodeWavToMonoFloat32(buffer);
    const startedAtMs = Math.round(elapsed);
    elapsed += decoded.durationSeconds * 1_000;
    const endedAtMs = Math.round(elapsed);
    const saved = recording.segments.find(s => s.sequence === sequence);
    if (saved && saved.startedAtMs === startedAtMs && saved.endedAtMs === endedAtMs) {
      onSegment(saved);
      return;
    }
    if (isMostlySilentPcm(decoded.samples)) return;
    const text = await recognize(buffer, 'audio/wav', `recording-${sequence}.wav`);
    if (text) onSegment({ sequence, startedAtMs, endedAtMs, text });
  });
  return language;
}
