import { connectionProof } from './requestProof';
import { xopcLinkTransport } from './xopcLinkNative';
import { gatewayWebSocketOrigin } from './transport';
import { connection, webSocket } from '@kit.NetworkKit';
import { BusinessError, systemDateTime } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  XopcVoiceAudioFrame,
  XopcVoiceClientCapabilities,
  XopcVoiceClientPayload,
  XopcVoiceServerEvent,
  XopcVoiceSession,
} from '../model/voice';
import {
  XOPC_VOICE_PROTOCOL_VERSION,
  XOPC_VOICE_PROXY_WS_PATH,
  XOPC_VOICE_WS_PATH,
  xopcDecodeVoiceAudio,
  xopcEncodeVoiceUplink,
  xopcParseVoiceEvent,
  xopcVoiceClientMessage,
} from '../common/voiceProtocol';

const XOPC_VOICE_RESUME_BACKOFF_MS: number[] = [250, 500, 1000, 2000, 4000, 8000];
const XOPC_VOICE_RESUME_ATTEMPT_TIMEOUT_MS: number = 5000;
const XOPC_VOICE_DEFAULT_RESUME_GRACE_MS: number = 30000;

export interface XopcVoiceSendResult {
  accepted: boolean;
  quality: string;
  queueAgeMs: number;
}

interface XopcVoiceQueuedInput {
  queuedAtMs: number;
  audioBytes: number;
  wireBytes: number;
  inFlight: boolean;
}

export interface XopcVoiceInputDiagnostics {
  queuedAudioMs: number;
  queuedWireBytes: number;
  oldestWaitMs: number;
  peakWaitMs: number;
  droppedAudioMs: number;
}

export interface XopcVoiceTransportCallbacks {
  onEvent: (event: XopcVoiceServerEvent) => void;
  onAudio: (frame: XopcVoiceAudioFrame) => void;
  onClose: (reason: string) => void;
  onRtt: (milliseconds: number) => void;
  onReconnecting?: (attempt: number) => void;
  onResumed?: (connectionEpoch: number, replayedEventCount: number) => void;
}

interface XopcVoiceResumeAttemptResult {
  ok: boolean;
  fatalReason?: string;
  connectionEpoch?: number;
  replayedEventCount?: number;
}

export class XopcVoiceCallTransport {
  private callbacks: XopcVoiceTransportCallbacks;
  private socket?: webSocket.WebSocket;
  private session?: XopcVoiceSession;
  private clientCapabilities?: XopcVoiceClientCapabilities;
  private socketOrigin: string = '';
  private preferProxy: boolean = false;
  private generation: number = 0;
  private rejectPending?: (error: Error) => void;
  private sessionStartSent: boolean = false;
  private ready: boolean = false;
  private closed: boolean = true;
  private explicitStop: boolean = false;
  private resuming: boolean = false;
  private resumeTimer: number = -1;
  private currentEpoch: number = 1;
  private heartbeatIntervalMs: number = 15000;
  private eventSeq: number = 0;
  private audioSeq: number = 0;
  private streamId: number = 0;
  private inputSeq: number = 0;
  private inputStarted: boolean = false;
  private inputMuted: boolean = true;
  private activeResponseId: string = '';
  private lastPlayedDurationMs: number = 0;
  private streamToResponse: Map<number, string> = new Map<number, string>();
  private remainder: Uint8Array = new Uint8Array(0);
  private pendingBytes: number = 0;
  private pendingWireBytes: number = 0;
  private pendingFrames: XopcVoiceQueuedInput[] = [];
  private inputGeneration: number = 0;
  private remainderCapturedAtMs: number = 0;
  private peakWaitMs: number = 0;
  private droppedBytes: number = 0;
  private audioSendQueue: Promise<void> = Promise.resolve();
  private heartbeatTimer: number = -1;
  private lastActivity: number = 0;
  private lastPing: number = 0;
  private mediaClockBaseMs: number = 0;
  private networkWatch?: connection.NetConnection;
  private pathProbe: number = -1;

  constructor(callbacks: XopcVoiceTransportCallbacks) {
    this.callbacks = callbacks;
  }

  private now(): number {
    return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
  }

  async connect(
    origin: string,
    session: XopcVoiceSession,
    preferProxy: boolean = false,
    clientCapabilities?: XopcVoiceClientCapabilities,
  ): Promise<void> {
    if (
      session.protocolVersion !== XOPC_VOICE_PROTOCOL_VERSION ||
      session.websocketPath !== XOPC_VOICE_WS_PATH ||
      session.inputFormat.sampleRate !== 16000
    ) {
      throw new Error('SECURE_ROUTE_REQUIRED');
    }
    const socketOrigin = gatewayWebSocketOrigin(origin);
    await this.close();
    const generation = ++this.generation;
    this.sessionStartSent = false;
    this.closed = false;
    this.explicitStop = false;
    this.resuming = false;
    this.ready = false;
    this.session = session;
    this.clientCapabilities = clientCapabilities;
    this.socketOrigin = socketOrigin;
    this.preferProxy = preferProxy;
    this.currentEpoch = session.connectionEpoch;
    this.heartbeatIntervalMs = 15000;
    this.eventSeq = 0;
    this.audioSeq = 0;
    this.streamId = 0;
    this.activeResponseId = '';
    this.lastPlayedDurationMs = 0;
    this.streamToResponse.clear();
    this.inputMuted = true;
    this.rotateUtterance();
    this.lastPing = 0;
    this.mediaClockBaseMs = this.now();
    const direct = socketOrigin + XOPC_VOICE_WS_PATH;
    const proxy = socketOrigin + XOPC_VOICE_PROXY_WS_PATH;
    try {
      await this.open(preferProxy ? proxy : direct, generation);
    } catch (error) {
      if (generation !== this.generation) throw new Error('CANCELLED');
      // Never reuse a ticket after session.start; the next retry creates a new session.
      if (this.sessionStartSent || this.closed || preferProxy || (error as Error).message === 'PROTOCOL_ERROR') {
        throw new Error((error as Error).message || 'NETWORK');
      }
      await this.releaseSocket();
      await this.open(proxy, generation);
    }
  }

  private open(url: string, generation: number): Promise<void> {
    return new Promise<void>((resolve, reject): void => {
      const socket = webSocket.createWebSocket();
      this.socket = socket;
      let settled = false;
      const timeout = setTimeout((): void => {
        if (!settled) {
          settled = true;
          reject(new Error('CONNECT_TIMEOUT'));
        }
      }, 30000);
      this.rejectPending = (error: Error): void => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(error);
        }
      };
      socket.on('open', (_error: BusinessError, _value: Object): void => {
        if (generation !== this.generation || this.socket !== socket || settled || !this.session) return;
        this.sessionStartSent = true;
        const startPayload: XopcVoiceClientPayload = {
          sessionId: this.session.sessionId,
          ticket: this.session.ticket,
        };
        if (this.clientCapabilities) startPayload.clientCapabilities = this.clientCapabilities;
        this.send('session.start', startPayload);
      });
      socket.on('message', (_error: BusinessError, value: string | ArrayBuffer): void => {
        if (generation !== this.generation || this.socket !== socket) return;
        try {
          if (typeof value === 'string') {
            if (settled && !this.ready) return;
            const event = xopcParseVoiceEvent(value);
            this.receiveEvent(event);
            if (event.type === 'session.ready' && !settled) {
              settled = true;
              clearTimeout(timeout);
              this.rejectPending = undefined;
              this.ready = true;
              this.heartbeatIntervalMs = event.payload.heartbeatIntervalMs ?? 15000;
              this.startHeartbeat(generation, this.heartbeatIntervalMs);
              this.watchNetwork(generation);
              resolve();
            }
          } else {
            if (!this.ready) throw new Error('PROTOCOL_ERROR');
            const frame = xopcDecodeVoiceAudio(value);
            this.receiveAudio(frame);
          }
        } catch (error) {
          hilog.warn(0x0000, 'XopcVoice', 'Voice frame rejected: %{public}s', (error as Error).message || 'PROTOCOL_ERROR');
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(new Error('PROTOCOL_ERROR'));
          } else {
            this.fail('PROTOCOL_ERROR', generation, false);
          }
        }
      });
      socket.on('close', (_error: BusinessError, value: webSocket.CloseResult): void => {
        if (generation !== this.generation || this.socket !== socket) return;
        hilog.info(0x0000, 'XopcVoice', 'Voice socket closed: %{public}d', value.code);
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error('NETWORK'));
        } else if (!this.closed) {
          this.handleUnexpectedDrop('NETWORK', generation, value.code);
        }
      });
      socket.on('error', (error: BusinessError): void => {
        if (generation !== this.generation || this.socket !== socket) return;
        hilog.warn(0x0000, 'XopcVoice', 'Voice socket failed: %{public}d', error.code);
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error('NETWORK'));
        } else {
          this.handleUnexpectedDrop('NETWORK', generation);
        }
      });
      connectionProof(url, this.session!.ticket)
        .then((headers): Promise<boolean> => socket.connect(url, { header: headers }))
        .catch((error: Error): void => {
          hilog.warn(0x0000, 'XopcVoice', 'Voice connection failed: %{public}s', error.message || 'NETWORK');
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(new Error('NETWORK'));
          }
        });
    });
  }

  private handleUnexpectedDrop(reason: string, generation: number, closeCode?: number): void {
    if (generation !== this.generation || this.closed || this.resuming) return;
    const session = this.session;
    const canResume =
      this.ready &&
      !this.explicitStop &&
      closeCode !== 4400 &&
      closeCode !== 4401 &&
      session !== undefined &&
      typeof session.resumeToken === 'string' &&
      session.resumeToken.length > 0 &&
      (session.resumeGraceMs ?? 0) > 0;
    if (!canResume) {
      this.fail(reason, generation, false);
      return;
    }
    void this.attemptResumeLoop(reason, generation);
  }

  private async attemptResumeLoop(initialReason: string, generation: number): Promise<void> {
    const session = this.session;
    if (!session || generation !== this.generation || this.closed || this.resuming) return;
    this.resuming = true;
    this.ready = false;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = -1;
    this.stopNetworkWatch();
    await this.releaseSocket();

    const graceMs = Math.max(5000, Math.min(60000, session.resumeGraceMs || XOPC_VOICE_DEFAULT_RESUME_GRACE_MS));
    const startedAt = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
    const deadline = startedAt + graceMs;

    for (let attempt = 1; attempt <= XOPC_VOICE_RESUME_BACKOFF_MS.length; attempt++) {
      if (generation !== this.generation || this.closed || this.explicitStop) {
        this.resuming = false;
        return;
      }
      const now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
      if (now >= deadline) break;
      this.callbacks.onReconnecting?.(attempt);
      const delayMs = Math.min(XOPC_VOICE_RESUME_BACKOFF_MS[attempt - 1], Math.max(0, deadline - now));
      await this.waitResumeDelay(delayMs, generation);
      if (generation !== this.generation || this.closed || this.explicitStop) {
        this.resuming = false;
        return;
      }
      if (systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false) >= deadline) break;

      const direct = this.socketOrigin + XOPC_VOICE_WS_PATH;
      const proxy = this.socketOrigin + XOPC_VOICE_PROXY_WS_PATH;
      const primaryUrl = this.preferProxy ? proxy : direct;
      let result = await this.tryResumeOnce(primaryUrl, session, generation);
      if (!result.ok && !result.fatalReason && !this.preferProxy && generation === this.generation && !this.closed && !this.explicitStop) {
        result = await this.tryResumeOnce(proxy, session, generation);
      }

      if (generation !== this.generation || this.closed || this.explicitStop) {
        this.resuming = false;
        return;
      }
      if (result.ok) {
        this.resuming = false;
        this.callbacks.onResumed?.(result.connectionEpoch ?? this.currentEpoch, result.replayedEventCount ?? 0);
        return;
      }
      if (result.fatalReason) {
        this.resuming = false;
        this.fail(result.fatalReason, generation, true);
        return;
      }
    }

    this.resuming = false;
    if (generation === this.generation && !this.closed) {
      this.fail(initialReason || 'NETWORK', generation, true);
    }
  }

  private waitResumeDelay(delayMs: number, generation: number): Promise<void> {
    return new Promise<void>((resolve): void => {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = setTimeout((): void => {
        this.resumeTimer = -1;
        resolve();
      }, delayMs);
      if (generation !== this.generation || this.closed) {
        clearTimeout(this.resumeTimer);
        this.resumeTimer = -1;
        resolve();
      }
    });
  }

  private tryResumeOnce(
    url: string,
    session: XopcVoiceSession,
    generation: number,
  ): Promise<XopcVoiceResumeAttemptResult> {
    return new Promise<XopcVoiceResumeAttemptResult>((resolve): void => {
      const socket = webSocket.createWebSocket();
      let settled = false;
      const finish = (result: XopcVoiceResumeAttemptResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (!result.ok) {
          socket.off('open');
          socket.off('message');
          socket.off('close');
          socket.off('error');
          try { void socket.close(); } catch (_) {}
          if (this.socket === socket) this.socket = undefined;
        }
        resolve(result);
      };

      const timeout = setTimeout((): void => {
        finish({ ok: false });
      }, XOPC_VOICE_RESUME_ATTEMPT_TIMEOUT_MS);

      socket.on('open', (_error: BusinessError, _value: Object): void => {
        if (generation !== this.generation || this.closed || settled) {
          finish({ ok: false });
          return;
        }
        const resumePayload: XopcVoiceClientPayload = {
          sessionId: session.sessionId,
          resumeToken: session.resumeToken,
          lastServerSeq: this.eventSeq,
        };
        if (this.activeResponseId) {
          resumePayload.activeResponseId = this.activeResponseId;
          resumePayload.playedDurationMs = this.lastPlayedDurationMs;
        }
        if (this.clientCapabilities) resumePayload.clientCapabilities = this.clientCapabilities;
        socket.send(xopcVoiceClientMessage('session.resume', resumePayload)).catch((): void => {
          finish({ ok: false });
        });
      });

      socket.on('message', (_error: BusinessError, value: string | ArrayBuffer): void => {
        if (generation !== this.generation || this.closed) return;
        if (!settled) {
          if (typeof value !== 'string') {
            finish({ ok: false, fatalReason: 'PROTOCOL_ERROR' });
            return;
          }
          try {
            const event = xopcParseVoiceEvent(value);
            if (event.type === 'session.error' && !event.payload.recoverable) {
              finish({ ok: false, fatalReason: event.payload.code ?? 'SERVICE_UNAVAILABLE' });
              return;
            }
            if (event.type === 'session.closed') {
              finish({ ok: false, fatalReason: event.payload.reason ?? 'ended' });
              return;
            }
            if (event.type === 'session.resumed') {
              const nextEpoch = event.payload.connectionEpoch;
              if (nextEpoch === undefined || nextEpoch <= this.currentEpoch) {
                finish({ ok: false, fatalReason: 'PROTOCOL_ERROR' });
                return;
              }
              this.socket = socket;
              this.ready = true;
              this.discardQueuedInput();
              this.receiveEvent(event);
              this.startHeartbeat(generation, this.heartbeatIntervalMs);
              this.watchNetwork(generation);
              finish({
                ok: true,
                connectionEpoch: nextEpoch,
                replayedEventCount: event.payload.replayedEventCount ?? 0,
              });
              return;
            }
            // Replayed events sent prior to session.resumed (allow sequence gaps from evicted/non-replayed events)
            this.receiveEvent(event, true);
          } catch (_error) {
            finish({ ok: false, fatalReason: 'PROTOCOL_ERROR' });
          }
          return;
        }

        if (this.socket !== socket) return;
        try {
          if (typeof value === 'string') {
            const event = xopcParseVoiceEvent(value);
            this.receiveEvent(event);
          } else {
            if (!this.ready) throw new Error('PROTOCOL_ERROR');
            const frame = xopcDecodeVoiceAudio(value);
            this.receiveAudio(frame);
          }
        } catch (error) {
          hilog.warn(0x0000, 'XopcVoice', 'Voice frame rejected: %{public}s', (error as Error).message || 'PROTOCOL_ERROR');
          this.fail('PROTOCOL_ERROR', generation, false);
        }
      });

      socket.on('close', (_error: BusinessError, value: webSocket.CloseResult): void => {
        if (generation !== this.generation) return;
        if (!settled) {
          if (value.code === 4401 || value.code === 4400) {
            finish({ ok: false, fatalReason: 'SESSION_EXPIRED' });
          } else {
            finish({ ok: false });
          }
        } else if (this.socket === socket && !this.closed) {
          this.handleUnexpectedDrop('NETWORK', generation, value.code);
        }
      });

      socket.on('error', (_error: BusinessError): void => {
        if (generation !== this.generation) return;
        if (!settled) {
          finish({ ok: false });
        } else if (this.socket === socket && !this.closed) {
          this.handleUnexpectedDrop('NETWORK', generation);
        }
      });

      connectionProof(url, session.resumeToken)
        .then((headers): Promise<boolean> => socket.connect(url, { header: headers }))
        .catch((): void => {
          finish({ ok: false });
        });
    });
  }

  private registerStream(streamId: number, responseId: string): void {
    if (this.streamToResponse.size >= 1024) {
      const oldest = this.streamToResponse.keys().next().value;
      if (oldest !== undefined) this.streamToResponse.delete(oldest);
    }
    this.streamToResponse.set(streamId, responseId);
  }

  private receiveEvent(event: XopcVoiceServerEvent, allowSeqGap: boolean = false): void {
    const session = this.session;
    if (!session || event.sessionId !== session.sessionId) throw new Error('PROTOCOL_ERROR');
    if (event.seq <= this.eventSeq) throw new Error('PROTOCOL_ERROR');
    if (!allowSeqGap && event.type !== 'session.resumed' && event.seq !== this.eventSeq + 1) {
      throw new Error('PROTOCOL_ERROR');
    }
    this.eventSeq = event.seq;
    this.lastActivity = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
    if (event.type === 'session.ready') {
      if (
        this.ready ||
        event.payload.connectionEpoch !== this.currentEpoch ||
        event.payload.route?.engine !== session.route.engine
      ) {
        throw new Error('PROTOCOL_ERROR');
      }
    } else if (event.type === 'session.resumed') {
      const nextEpoch = event.payload.connectionEpoch;
      if (nextEpoch === undefined || nextEpoch <= this.currentEpoch) {
        throw new Error('PROTOCOL_ERROR');
      }
      this.currentEpoch = nextEpoch;
      this.audioSeq = 0;
    } else if (event.type === 'session.pong') {
      if (this.lastPing) this.callbacks.onRtt(this.lastActivity - this.lastPing);
      this.lastPing = 0;
    } else if (event.type === 'response.created') {
      if (event.payload.responseId) {
        this.activeResponseId = event.payload.responseId;
        this.lastPlayedDurationMs = 0;
        if (event.payload.streamId !== undefined) {
          this.registerStream(event.payload.streamId, event.payload.responseId);
        }
      }
    } else if (event.type === 'response.audio.started') {
      if (event.payload.responseId && event.payload.streamId !== undefined) {
        this.registerStream(event.payload.streamId, event.payload.responseId);
      }
    } else if (event.type === 'response.done' || event.type === 'response.cancelled') {
      if (event.payload.responseId && event.payload.responseId === this.activeResponseId) {
        this.activeResponseId = '';
        this.lastPlayedDurationMs = 0;
      }
    }
    this.callbacks.onEvent(event);
    if (event.type === 'session.error' && !event.payload.recoverable) {
      const code = event.payload.code ?? 'SERVICE_UNAVAILABLE';
      hilog.warn(0x0000, 'XopcVoice', 'Voice session failed: %{public}s', code);
      this.fail(code, this.generation, false);
    } else if (event.type === 'session.closed') {
      const reason = event.payload.reason ?? 'ended';
      hilog.info(0x0000, 'XopcVoice', 'Voice session ended: %{public}s', reason);
      this.fail(reason, this.generation, false);
    }
  }

  private receiveAudio(frame: XopcVoiceAudioFrame): void {
    const session = this.session;
    if (!session || frame.connectionEpoch !== this.currentEpoch || frame.seq !== this.audioSeq + 1) {
      throw new Error('PROTOCOL_ERROR');
    }
    this.audioSeq = frame.seq;
    this.lastActivity = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
    const resolvedResponseId = this.streamToResponse.get(frame.streamId) ?? this.activeResponseId;
    frame.responseId = resolvedResponseId;
    this.callbacks.onAudio(frame);
  }

  send(type: string, payload: XopcVoiceClientPayload): void {
    if (type === 'session.stop') {
      this.explicitStop = true;
    }
    if (type === 'response.audio.played' && payload.responseId && typeof payload.playedDurationMs === 'number') {
      if (payload.responseId === this.activeResponseId) {
        this.lastPlayedDurationMs = Math.max(this.lastPlayedDurationMs, payload.playedDurationMs);
      }
    }
    if (!this.socket || this.closed) return;
    const generation = this.generation;
    this.socket.send(xopcVoiceClientMessage(type, payload)).catch((_error: Error): void => {
      this.handleUnexpectedDrop('NETWORK', generation);
    });
    if (type === 'input.mute' && typeof payload.muted === 'boolean') {
      if (!this.inputMuted && payload.muted) this.discardQueuedInput();
      if (this.inputMuted && !payload.muted) this.rotateUtterance();
      this.inputMuted = payload.muted;
    }
  }

  audio(bytes: Uint8Array, capturedAtMs?: number): XopcVoiceSendResult {
    const session = this.session;
    if (!this.socket || !this.ready || this.closed || !session) {
      return { accepted: false, quality: 'critical', queueAgeMs: Number.POSITIVE_INFINITY };
    }
    if (this.inputMuted) return { accepted: false, quality: 'good', queueAgeMs: this.inputQueueAgeMs() };
    const now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
    const before = this.inputQueueAgeMs();
    if (before >= 300 || this.pendingBytes + this.remainder.byteLength + bytes.byteLength > 9600) {
      this.droppedBytes += bytes.byteLength;
      return { accepted: false, quality: 'critical', queueAgeMs: before };
    }
    const firstSampleAt = this.remainder.byteLength
      ? this.remainderCapturedAtMs
      : capturedAtMs ?? Math.max(0, now - bytes.byteLength / 32);
    const pending = new Uint8Array(this.remainder.byteLength + bytes.byteLength);
    pending.set(this.remainder);
    pending.set(bytes, this.remainder.byteLength);
    let offset = 0;
    while (offset + 640 <= pending.byteLength) {
      const audio = pending.slice(offset, offset + 640);
      offset += 640;
      const data = xopcEncodeVoiceUplink({
        connectionEpoch: this.currentEpoch,
        streamId: this.streamId,
        seq: ++this.inputSeq,
        timestampMs: Math.max(0, Math.round(firstSampleAt + (offset - 640) / 32 - this.mediaClockBaseMs)) >>> 0,
        codec: 'pcm_s16le',
        start: !this.inputStarted,
        end: false,
        audio,
      });
      this.inputStarted = true;
      this.pendingBytes += audio.byteLength;
      this.pendingWireBytes += data.byteLength;
      const queued: XopcVoiceQueuedInput = {
        queuedAtMs: now,
        audioBytes: audio.byteLength,
        wireBytes: data.byteLength,
        inFlight: false,
      };
      this.pendingFrames.push(queued);
      const socket = this.socket;
      const generation = this.generation;
      const inputGeneration = this.inputGeneration;
      this.audioSendQueue = this.audioSendQueue.then(async (): Promise<void> => {
        if (generation !== this.generation || inputGeneration !== this.inputGeneration || this.closed || this.socket !== socket) {
          return;
        }
        if (this.inputQueueAgeMs() >= 300) {
          this.discardQueuedInput();
          this.fail('INPUT_DROPPED', generation, false);
          return;
        }
        queued.inFlight = true;
        try {
          await socket.send(data);
        } catch (_error) {
          this.handleUnexpectedDrop('NETWORK', generation);
        } finally {
          if (generation === this.generation) {
            const index = this.pendingFrames.indexOf(queued);
            if (index >= 0) {
              this.pendingFrames.splice(index, 1);
              this.pendingBytes -= queued.audioBytes;
              this.pendingWireBytes -= queued.wireBytes;
            }
          }
        }
      });
    }
    this.remainder = pending.slice(offset);
    this.remainderCapturedAtMs = firstSampleAt + offset / 32;
    const queueAgeMs = this.inputQueueAgeMs();
    return {
      accepted: true,
      quality: queueAgeMs >= 300 ? 'critical' : queueAgeMs >= 120 ? 'degraded' : 'good',
      queueAgeMs,
    };
  }

  inputQueueAgeMs(): number {
    const first = this.pendingFrames[0];
    const age = first ? Math.max(0, systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false) - first.queuedAtMs) : 0;
    this.peakWaitMs = Math.max(this.peakWaitMs, age);
    return age;
  }

  inputDiagnostics(): XopcVoiceInputDiagnostics {
    const oldestWaitMs = this.inputQueueAgeMs();
    return {
      queuedAudioMs: this.pendingBytes / 32,
      queuedWireBytes: this.pendingWireBytes,
      oldestWaitMs,
      peakWaitMs: this.peakWaitMs,
      droppedAudioMs: this.droppedBytes / 32,
    };
  }

  private discardQueuedInput(): void {
    ++this.inputGeneration;
    this.droppedBytes += this.remainder.byteLength;
    this.remainder = new Uint8Array(0);
    const remaining: XopcVoiceQueuedInput[] = [];
    for (const frame of this.pendingFrames) {
      if (frame.inFlight) remaining.push(frame);
      else {
        this.droppedBytes += frame.audioBytes;
        this.pendingBytes -= frame.audioBytes;
        this.pendingWireBytes -= frame.wireBytes;
      }
    }
    this.pendingFrames = remaining;
    this.rotateUtterance();
  }

  private rotateUtterance(): void {
    ++this.streamId;
    this.inputSeq = 0;
    this.inputStarted = false;
    this.remainder = new Uint8Array(0);
  }

  private startHeartbeat(generation: number, interval: number): void {
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval((): void => {
      if (generation !== this.generation || this.closed) return;
      const now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
      if (now - this.lastActivity >= 15000) this.handleUnexpectedDrop('NETWORK', generation);
      else this.ping(now);
    }, Math.min(5000, Math.max(1000, interval)));
  }

  private ping(now: number): void {
    if (this.lastPing) return;
    this.lastPing = now;
    this.send('session.ping', {});
  }

  private watchNetwork(generation: number): void {
    try {
      let networkId = connection.getDefaultNetSync().netId;
      const watcher = connection.createNetConnection();
      this.networkWatch = watcher;
      watcher.on('netAvailable', (handle: connection.NetHandle): void => {
        if (generation !== this.generation || this.closed || !handle.netId || handle.netId === networkId) return;
        const hadNetwork = networkId !== 0;
        networkId = handle.netId;
        if (!hadNetwork) return;
        const started = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
        hilog.info(0x0000, 'XopcVoice', 'Voice default network changed');
        if (xopcLinkTransport.hasActiveRuntime()) {
          void xopcLinkTransport.notifyNetworkChanged().catch((_error: Error): void => {});
        }
        this.ping(started);
        clearTimeout(this.pathProbe);
        this.pathProbe = setTimeout((): void => {
          if (generation === this.generation && this.lastActivity < started) {
            this.handleUnexpectedDrop('NETWORK', generation);
          }
        }, 2000);
      });
      watcher.register((error: BusinessError): void => {
        if (!error && this.networkWatch !== watcher) watcher.unregister((_error: BusinessError): void => {});
      });
    } catch (_) {
      /* The regular heartbeat still detects a broken route. */
    }
  }

  private stopNetworkWatch(): void {
    clearTimeout(this.pathProbe);
    this.pathProbe = -1;
    const watcher = this.networkWatch;
    this.networkWatch = undefined;
    try {
      watcher?.unregister((_error: BusinessError): void => {});
    } catch (_) {}
  }

  private fail(reason: string, generation: number, forceNotifyClose: boolean): void {
    if (generation !== this.generation || this.closed) return;
    hilog.warn(0x0000, 'XopcVoice', 'Voice transport stopped: %{public}s', reason);
    const wasReady = this.ready || forceNotifyClose;
    this.rejectPending?.(new Error(reason));
    this.rejectPending = undefined;
    clearTimeout(this.resumeTimer);
    this.resumeTimer = -1;
    this.resuming = false;
    this.closed = true;
    this.ready = false;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = -1;
    this.stopNetworkWatch();
    void this.releaseSocket();
    if (wasReady) this.callbacks.onClose(reason);
  }

  private async releaseSocket(): Promise<void> {
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    socket.off('open');
    socket.off('message');
    socket.off('close');
    socket.off('error');
    try {
      await socket.close();
    } catch (_) {}
  }

  async close(): Promise<void> {
    this.rejectPending?.(new Error('CANCELLED'));
    this.rejectPending = undefined;
    clearTimeout(this.resumeTimer);
    this.resumeTimer = -1;
    this.resuming = false;
    ++this.generation;
    this.closed = true;
    this.explicitStop = true;
    this.ready = false;
    this.session = undefined;
    this.clientCapabilities = undefined;
    this.inputMuted = true;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = -1;
    this.stopNetworkWatch();
    ++this.inputGeneration;
    this.pendingBytes = 0;
    this.pendingWireBytes = 0;
    this.pendingFrames = [];
    this.peakWaitMs = 0;
    this.droppedBytes = 0;
    this.streamToResponse.clear();
    this.activeResponseId = '';
    this.lastPlayedDurationMs = 0;
    this.mediaClockBaseMs = 0;
    this.audioSendQueue = Promise.resolve();
    await this.releaseSocket();
  }
}
