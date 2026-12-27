import type { StreamingSttEvent, StreamingSttSession } from '../../media-understanding/types.js';
import { createLogger } from '../../utils/logger.js';
import { PlatformVoiceError } from '../platform-streams.js';
import type { VoiceEngine, VoiceEventSink } from './engine.js';
import type { VoiceTicketClaim } from './runtime.types.js';

const log = createLogger('Voice:Dictation');

export function createDictationVoiceEngine(options: {
  claim: VoiceTicketClaim;
  signal: AbortSignal;
  send: VoiceEventSink;
  onClose: (reason: string, notify: boolean) => Promise<void>;
}): VoiceEngine {
  const { claim, send } = options;
  const stt = claim.stt;
  if (!stt) throw new Error('Dictation requires a streaming transcription route');

  let closed = false;
  let sttSession: StreamingSttSession | undefined;
  let closing: Promise<void> | undefined;
  let finalCount = 0;
  let committing = false;
  const finalizedUtterances = new Set<string>();

  async function openSttSession(consumed: VoiceTicketClaim): Promise<StreamingSttSession> {
    return stt!.plugin.openAudioStream({
      model: stt!.model,
      inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
      ...(stt!.apiKey ? { apiKey: stt!.apiKey } : {}),
      ...(stt!.baseUrl ? { baseUrl: stt!.baseUrl } : {}),
      ...(stt!.headers ? { headers: stt!.headers } : {}),
      ...(stt!.language ? { language: stt!.language } : {}),
      ...(stt!.prompt ? { prompt: stt!.prompt } : {}),
      turnDetection: {
        mode: 'server_vad',
        silenceDurationMs: consumed.silenceDurationMs,
        ...(stt!.speechNoiseThreshold !== undefined ? { speechNoiseThreshold: stt!.speechNoiseThreshold } : {}),
      },
      timeoutMs: 15_000,
      signal: options.signal,
      onEvent: (event) => onSttEvent(event),
    });
  }

  function onSttEvent(event: StreamingSttEvent): void {
    if (closed) return;
    if (event.type === 'ready' || event.type === 'usage') return;
    if (event.type === 'error') {
      const message = event.error instanceof PlatformVoiceError ? event.error.clientMessage : 'Streaming transcription failed';
      log.warn({ err: event.error, sessionId: claim.sessionId, provider: stt!.route.provider }, `Realtime STT failed: ${message}`);
      send('session.error', { code: 'PROVIDER_ERROR', message, recoverable: false });
      void options.onClose('provider_error', true);
      return;
    }
    if (finalizedUtterances.has(event.utteranceId)) return;
    if (event.type === 'speech_started') {
      send('input.speech_started', { utteranceId: event.utteranceId });
      return;
    }
    if (event.type === 'speech_stopped') {
      send('input.speech_stopped', { utteranceId: event.utteranceId });
      return;
    }
    if (event.type === 'transcript_delta') {
      send('input.transcript.delta', {
        utteranceId: event.utteranceId,
        revision: event.revision,
        text: event.text,
      });
      return;
    }
    if (event.type === 'transcript_final') {
      const text = event.text.trim();
      if (!text) return;
      if (finalizedUtterances.size >= 10_000) {
        void options.onClose('utterance_limit', true);
        return;
      }
      finalizedUtterances.add(event.utteranceId);
      finalCount += 1;
      send('input.transcript.final', {
        utteranceId: event.utteranceId,
        revision: event.revision,
        text,
        ...(event.language === 'zh' || event.language === 'en' ? { language: event.language } : {}),
      });
    }
  }

  return {
    async start() {
      const opened = await openSttSession(claim);
      if (closed || options.signal.aborted) {
        opened.abort('session_closed');
        throw new Error('Voice session closed during initialization');
      }
      sttSession = opened;
    },
    setInputMuted() {},
    appendAudio(bytes) {
      if (closed || !sttSession || committing) throw new Error('Voice input is not ready');
      sttSession.appendAudio(bytes);
    },
    async commit() {
      if (claim.request.purpose !== 'dictation' || committing || !sttSession || closed) {
        throw new Error('Input cannot be committed');
      }
      committing = true;
      await sttSession.commit();
      if (closed) return;
      if (finalCount === 0) {
        send('session.error', { code: 'EMPTY_UTTERANCE', message: 'No speech was recognized', recoverable: true });
      }
      await options.onClose('input_committed', true);
    },
    cancel() { return false; },
    async cancelTask() { return false; },
    acknowledge() {},
    close() {
      if (closing) return closing;
      closed = true;
      sttSession?.abort('session_closed');
      closing = Promise.resolve();
      return closing;
    },
  };
}
