import {
  VOICE_REALTIME_PROTOCOL_V4,
  VOICE_V4_FRAME_FLAGS,
  VoiceReceiveStateV4,
  createVoiceSessionResponseV4Schema,
  decodeVoiceV4Frame,
  encodeVoiceV4Frame,
  isVoiceV4Frame,
  parseVoiceServerEventV4,
  type CreateVoiceSessionResponseV4,
  type HiggsVoice,
  type VoiceClientCapabilities,
  type VoiceClientMessageV4,
  type VoiceMediaTransport,
  type VoiceServerEventV4,
} from '@xopcai/realtime-protocol/voice';

import { SessionManager } from '@/features/chat/session/session-manager';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

import { WebRtcVoiceMediaClient } from './webrtc-media';

export type NegotiatedVoiceSession = CreateVoiceSessionResponseV4;
export type AnyVoiceServerEvent = VoiceServerEventV4;

export interface VoiceSessionClientOptions {
  signal?: AbortSignal;
  timingMetrics?: readonly string[];
  purpose: 'dictation' | 'conversation';
  testHiggsVoice?: HiggsVoice;
  conversationId?: string;
  language?: 'auto' | 'zh' | 'en';
  clientCapabilities?: Partial<VoiceClientCapabilities>;
  mediaStream?: MediaStream;
  onRemoteAudioStream?: (stream: MediaStream) => void;
  onEvent: (event: VoiceServerEventV4) => void;
  onAudio?: (audio: ArrayBuffer, responseId: string) => void;
  onReconnecting?: (attempt: number) => void;
  onResumed?: () => void;
  onClose?: (reason: string) => void;
}

const CANCEL_SESSION_TIMEOUT_MS = 1_200;
const RESUME_RETRY_DELAYS_MS = [300, 600, 1_200, 2_400, 4_000] as const;
export const MAX_MULTIMODAL_ATTACHMENT_REF_BYTES = 128 * 1024;

function websocketUrl(path: string): string {
  const url = new URL(apiUrl(path));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

function resolveClientCapabilities(
  overrides?: Partial<VoiceClientCapabilities>,
): VoiceClientCapabilities {
  const defaultPlatform: VoiceClientCapabilities['platform'] =
    typeof window !== 'undefined' && 'electronAPI' in window ? 'electron' : 'web';
  return {
    hardwareAec: overrides?.hardwareAec ?? false,
    localBargeInFade: overrides?.localBargeInFade ?? true,
    richCards: overrides?.richCards ?? true,
    multimodalInput: overrides?.multimodalInput ?? 'snapshot',
    platform: overrides?.platform ?? defaultPlatform,
  };
}

function resolveMediaPreferences(purpose: 'dictation' | 'conversation'): VoiceMediaTransport[] {
  return purpose === 'conversation' ? ['webrtc-opus', 'websocket-pcm'] : ['websocket-pcm'];
}

export class VoiceSessionClient {
  private socket: WebSocket;
  private readonly receive: VoiceReceiveStateV4;
  private webrtc: WebRtcVoiceMediaClient | undefined;
  private activeTransport: VoiceMediaTransport;
  private cleanupAbortListener: (() => void) | undefined;
  private heartbeatId: number | undefined;
  private resumeTimerId: number | undefined;
  private inputRemainder = new Uint8Array();
  private streamId = 1;
  private inputSeq = 0;
  private uplinkTimestampMs = 0;
  private stoppedExplicitly = false;
  private reconnecting = false;
  private activeResponseId: string | undefined;
  private lastPlayedMs = 0;
  private heartbeatIntervalMs = 15_000;

  private constructor(
    socket: WebSocket,
    readonly session: CreateVoiceSessionResponseV4,
    private readonly options: VoiceSessionClientOptions,
    private readonly timingMetrics: readonly string[] = [],
    private readonly clientCapabilities: VoiceClientCapabilities = resolveClientCapabilities(options.clientCapabilities),
  ) {
    this.socket = socket;
    this.activeTransport = session.media.transport;
    this.receive = new VoiceReceiveStateV4(session);
  }

  get isV4(): boolean {
    return true;
  }

  get currentEpoch(): number {
    return this.receive.currentEpoch;
  }

  get bargeInEnabled(): boolean {
    return this.session.bargeIn.enabled;
  }

  get bargeInMode(): 'acoustic_instant' | 'transcript_guarded' {
    return this.session.bargeIn.mode;
  }

  get localBargeInFadeMs(): number {
    return this.session.bargeIn.localFadeMs;
  }

  static async preflight(
    options: Pick<VoiceSessionClientOptions, 'purpose' | 'testHiggsVoice' | 'conversationId' | 'signal' | 'clientCapabilities'>,
  ): Promise<string[]> {
    if (options.purpose === 'conversation' && options.conversationId) {
      await new SessionManager().materialize(options.conversationId, 'voice');
    }
    const result = await fetchJson<{ timingMetrics?: string[] }>(apiUrl('/api/voice/realtime/preflight'), {
      method: 'POST',
      signal: options.signal,
      body: JSON.stringify({
        purpose: options.purpose,
        ...(options.testHiggsVoice ? { testHiggsVoice: options.testHiggsVoice } : {}),
        ...(options.conversationId ? { conversationId: options.conversationId } : {}),
        supportedProtocolVersions: [VOICE_REALTIME_PROTOCOL_V4],
        mediaPreferences: resolveMediaPreferences(options.purpose),
        clientCapabilities: resolveClientCapabilities(options.clientCapabilities),
      }),
    });
    return result.timingMetrics ?? [];
  }

  static async connect(options: VoiceSessionClientOptions): Promise<VoiceSessionClient> {
    options.signal?.throwIfAborted();
    const clientCapabilities = resolveClientCapabilities(options.clientCapabilities);
    const requestBody = {
      purpose: options.purpose,
      ...(options.language ? { language: options.language } : {}),
      ...(options.testHiggsVoice ? { testHiggsVoice: options.testHiggsVoice } : {}),
      ...(options.conversationId ? { conversationId: options.conversationId } : {}),
      supportedProtocolVersions: [VOICE_REALTIME_PROTOCOL_V4],
      mediaPreferences: resolveMediaPreferences(options.purpose),
      clientCapabilities,
    };

    const response = await fetchJson<{ ok: true; payload: unknown }>(
      apiUrl('/api/voice/realtime/sessions'),
      {
        method: 'POST',
        signal: options.signal,
        body: JSON.stringify(requestBody),
      },
    );
    const session = createVoiceSessionResponseV4Schema.parse(response.payload);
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
    const client = new VoiceSessionClient(socket, session, options, options.timingMetrics, clientCapabilities);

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
        else if (ready) client.stop('surface_closed');
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      client.cleanupAbortListener = () => options.signal?.removeEventListener('abort', abort);
      if (options.signal?.aborted) { abort(); return; }
      socket.onerror = () => {
        if (!settled) fail(new Error('Realtime voice connection failed'));
      };
      socket.onclose = (event) => {
        if (!settled) {
          fail(new Error(event.reason || 'Realtime voice connection closed'));
        } else if (ready) {
          client.handleUnexpectedDisconnect(socket, event.reason);
        }
      };
      socket.onopen = () => {
        socket.send(JSON.stringify(client.buildEnvelope('session.start', {
          sessionId: session.sessionId,
          ticket: session.ticket,
          clientCapabilities,
        })));
      };
      socket.onmessage = (message) => {
        if (settled && !ready) return;
        if (typeof message.data !== 'string') {
          client.handleBinaryFrame(socket, message.data as ArrayBuffer);
          return;
        }
        try {
          const event = client.parseServerMessage(message.data);
          client.dispatchServerEvent(event);
          if (event.type === 'session.ready' && !settled) {
            if (event.payload.connectionEpoch !== session.connectionEpoch) throw new Error('Voice session mismatch');
            ready = true;
            settled = true;
            window.clearTimeout(timeout);
            client.heartbeatIntervalMs = event.payload.heartbeatIntervalMs;
            client.startHeartbeat(event.payload.heartbeatIntervalMs);
            client.setupNegotiatedMedia(event.payload.media);
            resolve();
          } else if (event.type === 'session.error' && !event.payload.recoverable) {
            client.stoppedExplicitly = true;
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

  private buildEnvelope(type: string, payload: Record<string, unknown>): VoiceClientMessageV4 {
    return {
      protocolVersion: VOICE_REALTIME_PROTOCOL_V4,
      messageId: crypto.randomUUID(),
      type,
      sentAt: Date.now(),
      payload,
    } as VoiceClientMessageV4;
  }

  private parseServerMessage(raw: string): VoiceServerEventV4 {
    return parseVoiceServerEventV4(JSON.parse(raw) as unknown);
  }

  private detachAbortListener(): void {
    const cleanup = this.cleanupAbortListener;
    this.cleanupAbortListener = undefined;
    cleanup?.();
  }

  private setupNegotiatedMedia(media: CreateVoiceSessionResponseV4['media']): void {
    this.activeTransport = media.transport;
    if (media.transport !== 'webrtc-opus') return;
    if (!this.options.mediaStream || typeof RTCPeerConnection === 'undefined') {
      this.fallbackToWebSocketPcm('webrtc_unavailable');
      return;
    }
    this.webrtc?.close();
    const webrtc = new WebRtcVoiceMediaClient({
      iceServers: media.webrtc?.iceServers ?? [],
      stream: this.options.mediaStream,
      sendSignal: (signal) => this.sendControl('media.webrtc.signal', signal as unknown as Record<string, unknown>),
      onRemoteTrack: (remoteStream) => this.options.onRemoteAudioStream?.(remoteStream),
      onFallback: (reason) => this.fallbackToWebSocketPcm(reason),
    });
    this.webrtc = webrtc;
    if (media.webrtc?.offerRequired !== false) {
      void webrtc.startOffer();
    }
  }

  private fallbackToWebSocketPcm(reason: string): void {
    if (this.activeTransport === 'websocket-pcm') return;
    const from = this.activeTransport;
    this.activeTransport = 'websocket-pcm';
    this.webrtc?.close();
    this.webrtc = undefined;
    this.sendControl('media.transport.fallback', {
      from,
      to: 'websocket-pcm',
      reason: reason.slice(0, 160),
    });
  }

  private dispatchServerEvent(event: VoiceServerEventV4): void {
    this.receive.event(event);
    if (event.type === 'media.webrtc.signal' && this.webrtc) {
      void this.webrtc.handleRemoteSignal(event.payload);
    } else if (event.type === 'response.created') {
      this.activeResponseId = event.payload.responseId;
      this.lastPlayedMs = 0;
    } else if (event.type === 'response.done' || event.type === 'response.cancelled') {
      if (this.activeResponseId === event.payload.responseId) {
        this.activeResponseId = undefined;
      }
    } else if (event.type === 'session.closed') {
      this.stoppedExplicitly = true;
      this.webrtc?.close();
      this.webrtc = undefined;
      this.detachAbortListener();
    } else if (event.type === 'session.error') {
      if (event.payload.code === 'WEBRTC_UNAVAILABLE' || event.payload.code === 'WEBRTC_SIGNAL_FAILED') {
        this.fallbackToWebSocketPcm(event.payload.code.toLowerCase());
      }
      if (!event.payload.recoverable) {
        this.stoppedExplicitly = true;
        this.webrtc?.close();
        this.webrtc = undefined;
        this.detachAbortListener();
      }
    }
    this.options.onEvent(event);
  }

  private handleBinaryFrame(sourceSocket: WebSocket, data: ArrayBuffer): void {
    if (sourceSocket !== this.socket) return;
    try {
      const bytes = new Uint8Array(data);
      if (!isVoiceV4Frame(bytes)) {
        throw new Error('Expected XOP4 voice media frame');
      }
      const frame = decodeVoiceV4Frame(bytes, 'downlink');
      const checked = this.receive.audioV4(frame, true);
      if (checked.accepted && checked.responseId) {
        this.options.onAudio?.(frame.payload.slice().buffer, checked.responseId);
      }
    } catch {
      sourceSocket.close(4400, 'Invalid voice audio frame');
    }
  }

  private handleUnexpectedDisconnect(closedSocket: WebSocket, reason: string): void {
    if (closedSocket !== this.socket) return;
    this.stopHeartbeat();
    if (
      this.stoppedExplicitly ||
      this.session.purpose !== 'conversation' ||
      this.reconnecting
    ) {
      this.webrtc?.close();
      this.webrtc = undefined;
      this.detachAbortListener();
      this.options.onClose?.(reason);
      return;
    }
    void this.attemptResumeLoop(reason);
  }

  private async attemptResumeLoop(initialReason: string): Promise<void> {
    this.reconnecting = true;
    const startedAt = performance.now();
    const deadline = startedAt + Math.max(5_000, this.session.resumeGraceMs - 1_500);

    for (let attempt = 1; attempt <= RESUME_RETRY_DELAYS_MS.length; attempt += 1) {
      if (this.stoppedExplicitly || performance.now() >= deadline) break;
      this.options.onReconnecting?.(attempt);
      const delayMs = RESUME_RETRY_DELAYS_MS[attempt - 1];
      await new Promise<void>((resolve) => {
        this.resumeTimerId = window.setTimeout(() => {
          this.resumeTimerId = undefined;
          resolve();
        }, delayMs);
      });
      if (this.stoppedExplicitly) break;
      const resumed = await this.tryResumeOnce(this.session);
      if (resumed) {
        this.reconnecting = false;
        this.reportMetricsBatch([{
          name: 'reconnect_resume_ms',
          valueMs: Math.round(performance.now() - startedAt),
          pathKind: 'websocket',
        }]);
        this.options.onResumed?.();
        return;
      }
    }

    this.reconnecting = false;
    this.webrtc?.close();
    this.webrtc = undefined;
    this.detachAbortListener();
    if (!this.stoppedExplicitly) {
      this.options.onClose?.(initialReason || 'resume_failed');
    }
  }

  private tryResumeOnce(session: CreateVoiceSessionResponseV4): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let nextSocket: WebSocket;
      try {
        nextSocket = new WebSocket(websocketUrl(session.websocketPath));
      } catch {
        resolve(false);
        return;
      }
      nextSocket.binaryType = 'arraybuffer';
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        if (!ok) {
          try { nextSocket.close(); } catch { /* ignore */ }
        }
        resolve(ok);
      };
      const timeout = window.setTimeout(() => finish(false), 5_000);

      nextSocket.onerror = () => finish(false);
      nextSocket.onclose = (event) => {
        if (!settled) {
          if (event.code === 4401) this.stoppedExplicitly = true;
          finish(false);
        } else if (nextSocket === this.socket) {
          this.handleUnexpectedDisconnect(nextSocket, event.reason);
        }
      };
      nextSocket.onopen = () => {
        this.receive.beginResume();
        const lastServerSeq = this.receive.lastEventSeq;
        nextSocket.send(JSON.stringify(this.buildEnvelope('session.resume', {
          sessionId: session.sessionId,
          resumeToken: session.resumeToken,
          lastServerSeq,
          ...(this.activeResponseId ? { activeResponseId: this.activeResponseId, playedDurationMs: this.lastPlayedMs } : {}),
          clientCapabilities: this.clientCapabilities,
        })));
      };
      nextSocket.onmessage = (message) => {
        if (typeof message.data !== 'string') {
          if (settled && nextSocket === this.socket) {
            this.handleBinaryFrame(nextSocket, message.data as ArrayBuffer);
          }
          return;
        }
        try {
          const event = this.parseServerMessage(message.data);
          if (event.type === 'session.resumed' && !settled) {
            this.socket = nextSocket;
            this.streamId += 1;
            this.inputSeq = 0;
            this.inputRemainder = new Uint8Array();
            this.dispatchServerEvent(event);
            this.startHeartbeat(this.heartbeatIntervalMs);
            finish(true);
            return;
          }
          this.dispatchServerEvent(event);
        } catch {
          if (settled) nextSocket.close(4400, 'Invalid voice protocol frame');
          else finish(false);
        }
      };
    });
  }

  sendAudio(audio: ArrayBuffer): void {
    if (!audio.byteLength || this.webrtc?.isConnected || this.socket.readyState !== WebSocket.OPEN) return;
    const bytes = new Uint8Array(audio);
    const pending = new Uint8Array(this.inputRemainder.byteLength + bytes.byteLength);
    pending.set(this.inputRemainder);
    pending.set(bytes, this.inputRemainder.byteLength);
    let offset = 0;
    while (offset + 640 <= pending.byteLength) {
      const chunk = pending.slice(offset, offset + 640);
      const seq = ++this.inputSeq;
      const frame = encodeVoiceV4Frame({
        kind: 'uplink',
        codec: 'pcm_s16le',
        connectionEpoch: this.currentEpoch,
        durationMs: 20,
        streamId: this.streamId,
        seq,
        timestampMs: this.uplinkTimestampMs,
        flags: seq === 1 ? VOICE_V4_FRAME_FLAGS.start : 0,
        payload: chunk,
      });
      this.uplinkTimestampMs += 20;
      this.socket.send(frame.buffer as ArrayBuffer);
      offset += 640;
    }
    this.inputRemainder = pending.slice(offset);
  }

  reportMetric(
    responseId: string,
    metric: 'speech_end_to_audio_received' | 'speech_end_to_audio_scheduled' | 'local_stop',
    durationMs: number,
  ): void {
    if (metric === 'speech_end_to_audio_scheduled' && !this.timingMetrics.includes(metric)) return;
    this.sendControl('session.metric', {
      responseId,
      metric,
      durationMs: Math.min(600_000, Math.max(0, durationMs)),
    });
  }

  reportMetricsBatch(
    samples: Array<{
      name:
        | 'speech_end_to_audio_received'
        | 'speech_end_to_audio_scheduled'
        | 'speech_end_to_audio_buffered'
        | 'local_stop'
        | 'barge_in_fade_ms'
        | 'reconnect_resume_ms'
        | 'jitter_ms'
        | 'underrun_count'
        | 'plc_rate_pct';
      valueMs?: number;
      count?: number;
      responseId?: string;
      pathKind?: 'direct_lan' | 'direct_ipv6' | 'direct_ipv4' | 'relay' | 'websocket' | 'unknown';
    }>,
  ): void {
    if (samples.length === 0) return;
    this.sendControl('session.metrics_batch', { samples });
  }

  reportLocalBargeIn(responseId: string, playedBytes: number, sampleRate = 24_000, peakRms?: number): void {
    const bytesPerMs = (sampleRate * 2) / 1_000;
    const playedDurationMs = bytesPerMs > 0 ? Math.floor(playedBytes / bytesPerMs) : 0;
    this.receive?.cancel(responseId);
    this.sendControl('barge_in.local', {
      responseId,
      playedDurationMs,
      detectedAtMs: Date.now(),
      ...(peakRms !== undefined ? { peakRms: Math.min(1, Math.max(0, peakRms)) } : {}),
    });
  }

  submitApprovalDecision(requestId: string, decision: 'approve' | 'reject', source: 'tap' | 'voice' = 'tap'): void {
    this.sendControl('approval.decision', { requestId, decision, source });
  }

  sendMultimodalAttachment(input: {
    attachmentId: string;
    mimeType: string;
    kind: 'image' | 'screen';
    urlOrBase64Ref: string;
    caption?: string;
  }): void {
    if (input.urlOrBase64Ref.length > MAX_MULTIMODAL_ATTACHMENT_REF_BYTES) {
      throw new Error('Multimodal attachment exceeds 128 KB limit');
    }
    this.sendControl('input.multimodal_attachment', input);
  }

  setInputMuted(muted: boolean): void {
    this.sendControl('input.mute', { muted });
    this.inputRemainder = new Uint8Array();
    if (!muted) {
      this.streamId += 1;
      this.inputSeq = 0;
    }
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
    const playedDurationMs = bytesPerMs > 0 ? Math.floor(playedBytes / bytesPerMs) : 0;
    this.lastPlayedMs = Math.max(this.lastPlayedMs, playedDurationMs);
    this.sendControl('response.audio.played', {
      responseId,
      playedDurationMs,
    });
  }

  stop(reason: 'user_finished' | 'surface_closed' | 'replaced' = 'user_finished'): void {
    this.stoppedExplicitly = true;
    this.stopHeartbeat();
    this.webrtc?.close();
    this.webrtc = undefined;
    this.detachAbortListener();
    if (this.resumeTimerId !== undefined) {
      window.clearTimeout(this.resumeTimerId);
      this.resumeTimerId = undefined;
    }
    if (this.socket.readyState === WebSocket.OPEN) {
      this.sendControl('session.stop', { reason });
    } else {
      this.socket.close();
    }
  }

  private sendControl(type: string, payload: Record<string, unknown>): void {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    if (type === 'response.stop_playback' && typeof payload.responseId === 'string') {
      this.receive?.cancel(payload.responseId);
    }
    this.socket.send(JSON.stringify(this.buildEnvelope(type, payload)));
  }

  private startHeartbeat(intervalMs: number): void {
    this.stopHeartbeat();
    this.heartbeatId = window.setInterval(() => this.sendControl('session.ping', {}), intervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatId !== undefined) window.clearInterval(this.heartbeatId);
    this.heartbeatId = undefined;
  }
}
