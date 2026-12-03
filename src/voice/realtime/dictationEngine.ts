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
  let muted = false;
  let sttGeneration = 0;
  let sttAbort = new AbortController();
  let inputReset: Promise<void> | undefined;
  let bufferedAudio: Uint8Array[] = [];
  let bufferedBytes = 0;
  let finalCount = 0;
  let committing = false;
  const finalizedUtterances = new Set<string>();

  async function openSttSession(consumed: VoiceTicketClaim): Promise<StreamingSttSession> {
    const generation = sttGeneration;
    return stt!.plugin.openAudioStream({
      model: stt!.model,
      inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
      ...(stt!.apiKey ? { apiKey: stt!.apiKey } : {}),
      ...(stt!.baseUrl ? { baseUrl: stt!.baseUrl } : {}),
      ...(stt!.headers ? { headers: stt!.headers } : {}),
      ...(stt!.language ? { language: stt!.language } : {}),
      ...(stt!.prompt ? { prompt: stt!.prompt } : {}),
      turnDetection: {
        mode: consumed.inputMode,
        silenceDurationMs: consumed.silenceDurationMs,
      },
      timeoutMs: 15_000,
      signal: AbortSignal.any([options.signal, sttAbort.signal]),
      onEvent: (event) => { if (generation === sttGeneration) onSttEvent(event); },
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
    if (muted || finalizedUtterances.has(event.utteranceId)) return;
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

  function discardInput(): Promise<void> {
    bufferedAudio = [];
    bufferedBytes = 0;
    const generation = ++sttGeneration;
    sttAbort.abort('input_discarded');
    sttAbort = new AbortController();
    sttSession?.abort('input_discarded');
    sttSession = undefined;
    inputReset = openSttSession(claim).then((opened) => {
      if (closed || generation !== sttGeneration) { opened.abort('input_replaced'); return; }
      sttSession = opened;
      for (const bytes of bufferedAudio) opened.appendAudio(bytes);
      bufferedAudio = [];
      bufferedBytes = 0;
    }).catch((error) => { if (!closed && generation === sttGeneration) throw error; });
    return inputReset;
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
    async setInputMuted(next) {
      if (closed || muted === next) return;
      muted = next;
      if (!next) return inputReset;
      return discardInput();
    },
    appendAudio(bytes) {
      if (muted) return;
      if (!closed && !sttSession && inputReset) {
        if (bufferedBytes + bytes.byteLength > 64_000) throw new Error('Voice input reset exceeded audio buffer');
        bufferedAudio.push(Uint8Array.from(bytes));
        bufferedBytes += bytes.byteLength;
        return;
      }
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
      sttAbort.abort('session_closed');
      sttSession?.abort('session_closed');
      closing = Promise.resolve(inputReset).then(() => {}, () => {});
      return closing;
    },
  };
}
