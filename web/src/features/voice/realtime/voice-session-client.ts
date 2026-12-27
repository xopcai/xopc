import {
  VoiceReceiveState,
  VOICE_REALTIME_PROTOCOL_VERSION,
  createVoiceSessionResponseSchema,
  parseVoiceServerEvent,
  decodeVoiceAudioFrame,
  encodeVoiceUplinkAudioFrame,
  type CreateVoiceSessionResponse,
  type HiggsVoice,
  type VoiceClientMessage,
  type VoiceServerEvent,
} from '@xopcai/realtime-protocol/voice';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { SessionManager } from '@/features/chat/session/session-manager';

interface VoiceSessionClientOptions {
  signal?: AbortSignal;
  timingMetrics?: readonly string[];
  purpose: 'dictation' | 'conversation';
  testHiggsVoice?: HiggsVoice;
  conversationId?: string;
  language?: 'zh' | 'en';
  onEvent: (event: VoiceServerEvent) => void;
  onAudio?: (audio: ArrayBuffer, responseId: string) => void;
  onClose?: (reason: string) => void;
}

function controlMessage(
  type: VoiceClientMessage['type'],
  payload: VoiceClientMessage['payload'],
): VoiceClientMessage {
  return {
    protocolVersion: VOICE_REALTIME_PROTOCOL_VERSION,
    messageId: crypto.randomUUID(),
    type,
    sentAt: Date.now(),
    payload,
  } as VoiceClientMessage;
}

const CANCEL_SESSION_TIMEOUT_MS = 1_200;

function websocketUrl(path: string): string {
  const url = new URL(apiUrl(path));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export class VoiceSessionClient {
  private receive: VoiceReceiveState;
  private heartbeatId: number | undefined;
  private inputRemainder = new Uint8Array();
  private utteranceId = crypto.randomUUID();
  private inputSeq = 0;

  private constructor(
    private readonly socket: WebSocket,
    readonly session: CreateVoiceSessionResponse,
    private readonly timingMetrics: readonly string[] = [],
  ) { this.receive = new VoiceReceiveState(session); }

  static async preflight(options: Pick<VoiceSessionClientOptions, 'purpose' | 'testHiggsVoice' | 'conversationId' | 'signal'>): Promise<string[]> {
    if (options.purpose === 'conversation' && options.conversationId) await new SessionManager().materialize(options.conversationId, 'voice');
    const result = await fetchJson<{ timingMetrics?: string[] }>(apiUrl('/api/voice/realtime/preflight'), {
      method: 'POST', signal: options.signal,
      body: JSON.stringify({ purpose: options.purpose, testHiggsVoice: options.testHiggsVoice, conversationId: options.conversationId,
        supportedProtocolVersions: [VOICE_REALTIME_PROTOCOL_VERSION], mediaPreferences: ['websocket-pcm'] }),
    });
    return result.timingMetrics ?? [];
  }

  static async connect(options: VoiceSessionClientOptions): Promise<VoiceSessionClient> {
    options.signal?.throwIfAborted();
    const response = await fetchJson<{ ok: true; payload: CreateVoiceSessionResponse }>(
      apiUrl('/api/voice/realtime/sessions'),
      {
        method: 'POST',
        signal: options.signal,
        body: JSON.stringify({
          purpose: options.purpose,
          ...(options.language ? { language: options.language } : {}),
          ...(options.testHiggsVoice ? { testHiggsVoice: options.testHiggsVoice } : {}),
          ...(options.conversationId ? { conversationId: options.conversationId } : {}),
          supportedProtocolVersions: [VOICE_REALTIME_PROTOCOL_VERSION],
          mediaPreferences: ['websocket-pcm'],
        }),
      },
    );
    const session = createVoiceSessionResponseSchema.parse(response.payload);
    let cancelPromise: Promise<void> | undefined;
    const cancelPendingSession = (): Promise<void> => {
      if (!cancelPromise) {
        cancelPromise = new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, CANCEL_SESSION_TIMEOUT_MS);
          void fetchJson(apiUrl('/api/voice/realtime/sessions/cancel'), {
            method: 'POST',
            body: JSON.stringify({ sessionId: session.sessionId, ticket: session.ticket }),
          })
            .catch(() => {})
            .finally(() => {
              window.clearTimeout(timer);
              resolve();
            });
        });
      }
      return cancelPromise;
    };
    if (options.signal?.aborted) {
      await cancelPendingSession();
      options.signal.throwIfAborted();
    }
    let socket: WebSocket;
    try {
      socket = new WebSocket(websocketUrl(session.websocketPath));
    } catch (error) {
      await cancelPendingSession();
      throw error;
    }
    socket.binaryType = 'arraybuffer';
    const client = new VoiceSessionClient(socket, session, options.timingMetrics);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let ready = false;
      let timeout: number | undefined;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        if (timeout !== undefined) window.clearTimeout(timeout);
        options.signal?.removeEventListener('abort', abort);
        socket.close();
        void cancelPendingSession().finally(() => reject(error));
      };
      timeout = window.setTimeout(() => fail(new Error('Realtime voice connection timed out')), 15_000);
      const abort = () => {
        if (!settled) fail(new Error('Realtime voice connection cancelled'));
        else if (ready) socket.close();
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      socket.addEventListener('close', () => options.signal?.removeEventListener('abort', abort), { once: true });
      if (options.signal?.aborted) { abort(); return; }
      socket.onerror = () => fail(new Error('Realtime voice connection failed'));
      socket.onclose = (event) => {
        if (!settled) fail(new Error(event.reason || 'Realtime voice connection closed'));
        else if (ready) options.onClose?.(event.reason);
      };
      socket.onopen = () => {
        socket.send(JSON.stringify(controlMessage('session.start', {
          sessionId: session.sessionId,
          ticket: session.ticket,
        })));
      };
      socket.onmessage = (message) => {
        if (settled && !ready) return;
        if (typeof message.data !== 'string') {
          try {
            const frame = decodeVoiceAudioFrame(new Uint8Array(message.data));
            if (client.receive.audio(frame)) options.onAudio?.(frame.audio.slice().buffer, frame.responseId);
          } catch { socket.close(4400, 'Invalid voice audio frame'); }
          return;
        }
        try {
          const event = parseVoiceServerEvent(JSON.parse(message.data) as unknown);
          client.receive.event(event);
          options.onEvent(event);
          if (event.type === 'session.ready' && !settled) {
            if (event.payload.connectionEpoch !== session.connectionEpoch) throw new Error('Voice session mismatch');
            ready = true;
            settled = true;
            window.clearTimeout(timeout);
            client.startHeartbeat(event.payload.heartbeatIntervalMs);
            resolve();
          } else if (event.type === 'session.error' && !event.payload.recoverable) {
            fail(new Error(event.payload.message));
          }
        } catch (error) {
          if (!settled) fail(error instanceof Error ? error : new Error(String(error)));
          else socket.close(4400, 'Invalid voice protocol frame');
        }
      };
    });
    return client;
  }

  sendAudio(audio: ArrayBuffer): void {
    if (!audio.byteLength || this.socket.readyState !== WebSocket.OPEN) return;
    const bytes = new Uint8Array(audio);
    const pending = new Uint8Array(this.inputRemainder.byteLength + bytes.byteLength);
    pending.set(this.inputRemainder); pending.set(bytes, this.inputRemainder.byteLength);
    let offset = 0;
    while (offset + 640 <= pending.byteLength) {
      const frame = encodeVoiceUplinkAudioFrame({ connectionEpoch: this.session.connectionEpoch,
        utteranceId: this.utteranceId, audioSeq: ++this.inputSeq, capturedAtMonotonicMs: performance.now(),
        durationMs: 20, ...(this.inputSeq === 1 ? { start: true } : {}), audio: pending.slice(offset, offset + 640) });
      this.socket.send(frame.buffer as ArrayBuffer);
      offset += 640;
    }
    this.inputRemainder = pending.slice(offset);
  }

  reportMetric(responseId: string, metric: 'speech_end_to_audio_received' | 'speech_end_to_audio_scheduled' | 'local_stop', durationMs: number): void {
    if (metric === 'speech_end_to_audio_scheduled' && !this.timingMetrics.includes(metric)) return;
    this.sendControl('session.metric', { responseId, metric, durationMs: Math.min(600_000, Math.max(0, durationMs)) });
  }

  setInputMuted(muted: boolean): void {
    this.sendControl('input.mute', { muted });
    this.inputRemainder = new Uint8Array();
    if (!muted) { this.utteranceId = crypto.randomUUID(); this.inputSeq = 0; }
  }

  commit(): void {
    this.sendControl('input.commit', {});
  }

  cancelResponse(responseId: string): void {
    this.sendControl('response.stop_playback', { responseId });
  }

  cancelTask(taskId: string): void {
    this.sendControl('task.cancel', { taskId });
  }

  acknowledgeAudio(responseId: string, playedBytes: number, sampleRate = 24_000): void {
    const bytesPerMs = (sampleRate * 2) / 1_000;
    this.sendControl('response.audio.played', {
      responseId,
      playedDurationMs: bytesPerMs > 0 ? Math.floor(playedBytes / bytesPerMs) : 0,
    });
  }

  stop(reason: 'user_finished' | 'surface_closed' | 'replaced' = 'user_finished'): void {
    this.stopHeartbeat();
    if (this.socket.readyState === WebSocket.OPEN) {
      this.sendControl('session.stop', { reason });
    } else {
      this.socket.close();
    }
  }

  private sendControl(type: VoiceClientMessage['type'], payload: VoiceClientMessage['payload']): void {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    if (type === 'response.stop_playback' && 'responseId' in payload) this.receive.cancel(payload.responseId);
    this.socket.send(JSON.stringify(controlMessage(type, payload)));
  }

  private startHeartbeat(intervalMs: number): void {
    this.stopHeartbeat();
    this.heartbeatId = window.setInterval(() => this.sendControl('session.ping', {}), intervalMs);
    this.socket.addEventListener('close', () => this.stopHeartbeat(), { once: true });
  }

  private stopHeartbeat(): void {
    if (this.heartbeatId === undefined) return;
    window.clearInterval(this.heartbeatId);
    this.heartbeatId = undefined;
  }
}
