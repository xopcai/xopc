import { BusinessError } from '@kit.BasicServicesKit';
import { webSocket } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { NOTE_RECORDING_TRACK_MIX, xopcEncodeLiveAudioFrame } from '../common/noteRecordingAudio';
import {
  NOTE_RECORDING_LIVE_WS_PROTOCOL,
  XopcNoteRecordingSegment,
  XopcNoteRecordingStreamTicket,
} from '../model/noteRecording';
import { XopcNoteRecordingRepository } from '../repository/noteRecordingRepository';
import { gatewaySession } from './gatewaySession';
import { connectionProof } from './requestProof';
import { gatewayWebSocketOrigin } from './transport';

export interface XopcNoteRecordingLiveStreamCallbacks {
  onTranscript: (text: string, segments: XopcNoteRecordingSegment[], interim: string) => void;
  onAvailability: (available: boolean) => void;
  onReconnecting?: (reconnecting: boolean) => void;
}

interface XopcBufferedAudioChunk {
  audioOffsetMs: number;
  pcm: Uint8Array;
}

interface XopcLiveServerMessage {
  type?: string;
  text?: string;
  reason?: string;
  confirmedAudioMs?: number;
  segment?: XopcNoteRecordingSegment;
}

interface XopcLiveSessionStartMessage {
  type: 'session.start';
  language?: string;
  tracks: string[];
  nextSequence: number;
  resumeFromAudioMs: number;
}

const MAX_BUFFERED_AUDIO_BYTES: number = 16000 * 2 * 4; // 4s ring buffer during handshake/reconnect
const COMMIT_TIMEOUT_MS: number = 1500;
const HEARTBEAT_INTERVAL_MS: number = 5000;

/** Live streaming STT client for /api/notes/recordings/live/v1/ws with automatic reconnect. */
export class XopcNoteRecordingLiveStream {
  private callbacks: XopcNoteRecordingLiveStreamCallbacks;
  private repository: XopcNoteRecordingRepository;
  private socket?: webSocket.WebSocket;
  private generation: number = 0;
  private noteId: string = '';
  private recordingId: string = '';
  private language?: string;
  private connected: boolean = false;
  private paused: boolean = false;
  private disabledByServer: boolean = false;
  private interrupted: boolean = false;
  private reconnectAttempt: number = 0;
  private reconnectTimer: number = -1;
  private lastConfirmedAudioMs: number = 0;
  private buffered: XopcBufferedAudioChunk[] = [];
  private bufferedBytes: number = 0;
  private segments: XopcNoteRecordingSegment[] = [];
  private interim: string = '';
  private heartbeatTimer: number = -1;
  private commitResolver?: () => void;

  constructor(
    callbacks: XopcNoteRecordingLiveStreamCallbacks,
    repository: XopcNoteRecordingRepository = new XopcNoteRecordingRepository(),
  ) {
    this.callbacks = callbacks;
    this.repository = repository;
  }

  getSegments(): XopcNoteRecordingSegment[] {
    return this.segments.slice();
  }

  isInterrupted(): boolean {
    return this.interrupted;
  }

  getCombinedTranscript(): string {
    const parts = this.segments.map((item: XopcNoteRecordingSegment): string => item.text.trim())
      .filter((text: string): boolean => text.length > 0);
    const tail = this.interim.trim();
    if (tail) parts.push(tail);
    return parts.join(' ').trim();
  }

  async start(noteId: string, recordingId: string, language?: string): Promise<void> {
    const generation = ++this.generation;
    this.noteId = noteId;
    this.recordingId = recordingId;
    this.language = language;
    this.connected = false;
    this.paused = false;
    this.disabledByServer = false;
    this.interrupted = false;
    this.reconnectAttempt = 0;
    this.lastConfirmedAudioMs = 0;
    this.segments = [];
    this.interim = '';
    this.clearReconnectTimer();
    await this.connectOnce(generation);
  }

  private async connectOnce(generation: number): Promise<void> {
    if (generation !== this.generation || this.disabledByServer) return;
    try {
      const ticket: XopcNoteRecordingStreamTicket = await this.repository.streamTicket(
        this.noteId,
        this.recordingId,
        this.language,
      );
      if (generation !== this.generation) return;
      if (!ticket.capabilities.streaming || ticket.protocol !== NOTE_RECORDING_LIVE_WS_PROTOCOL) {
        this.disabledByServer = true;
        this.callbacks.onAvailability(false);
        this.callbacks.onReconnecting?.(false);
        return;
      }
      const auth = await gatewaySession.transferAuth();
      if (generation !== this.generation) return;
      const wsOrigin = gatewayWebSocketOrigin(auth.origin);
      const url = wsOrigin + ticket.wsPath;
      const headers = await connectionProof(url, ticket.ticket);
      if (generation !== this.generation) return;
      headers['Sec-WebSocket-Protocol'] = ticket.protocol + ', ' + ticket.ticket;

      const socket = webSocket.createWebSocket();
      this.socket = socket;
      socket.on('open', (_error: BusinessError, _value: Object): void => {
        if (generation !== this.generation || this.socket !== socket) return;
        const nextSequence = this.nextSegmentSequence();
        const startMessage: XopcLiveSessionStartMessage = {
          type: 'session.start',
          tracks: ['mix'],
          nextSequence,
          resumeFromAudioMs: Math.max(0, Math.round(this.lastConfirmedAudioMs)),
        };
        if (this.language && this.language.trim()) startMessage.language = this.language.trim();
        void socket.send(JSON.stringify(startMessage)).catch((): void => {
          this.handleDisconnect(generation);
        });
      });
      socket.on('message', (_error: BusinessError, value: string | ArrayBuffer): void => {
        if (generation !== this.generation || this.socket !== socket || typeof value !== 'string') return;
        this.handleMessage(generation, value);
      });
      socket.on('close', (_error: BusinessError, _value: webSocket.CloseResult): void => {
        if (generation !== this.generation || this.socket !== socket) return;
        this.handleDisconnect(generation);
      });
      socket.on('error', (error: BusinessError): void => {
        if (generation !== this.generation || this.socket !== socket) return;
        hilog.warn(0x0000, 'XopcNoteRecording', 'Live stream error: %{public}d', error.code ?? 0);
        this.handleDisconnect(generation);
      });
      await socket.connect(url, { header: headers });
    } catch (_error) {
      if (generation === this.generation) {
        this.handleDisconnect(generation);
      }
    }
  }

  sendAudio(pcm: Uint8Array, audioOffsetMs: number): void {
    if (this.disabledByServer || !pcm.byteLength) return;
    if (this.socket && this.connected) {
      const generation = this.generation;
      const copy = pcm.slice();
      const frame = xopcEncodeLiveAudioFrame(NOTE_RECORDING_TRACK_MIX, audioOffsetMs, copy);
      void this.socket.send(frame).catch((): void => {
        if (generation === this.generation) {
          this.enqueueBufferedChunk(copy, audioOffsetMs);
        }
        this.handleDisconnect(generation);
      });
      return;
    }
    this.enqueueBufferedChunk(pcm.slice(), audioOffsetMs);
  }

  private enqueueBufferedChunk(pcm: Uint8Array, audioOffsetMs: number): void {
    this.buffered.push({ audioOffsetMs, pcm });
    this.bufferedBytes += pcm.byteLength;
    while (this.bufferedBytes > MAX_BUFFERED_AUDIO_BYTES && this.buffered.length > 1) {
      const dropped = this.buffered.shift();
      if (dropped) this.bufferedBytes -= dropped.pcm.byteLength;
    }
  }

  pause(): void {
    this.paused = true;
    if (!this.socket || !this.connected) return;
    void this.socket.send(JSON.stringify({ type: 'stream.pause' })).catch((): void => {});
  }

  resume(timelineOffsetMs: number): void {
    this.paused = false;
    if (!this.socket || !this.connected) return;
    void this.socket.send(JSON.stringify({
      type: 'stream.resume',
      timelineOffsetMs: Math.max(0, Math.round(timelineOffsetMs)),
    })).catch((): void => {});
  }

  async commitAndClose(): Promise<void> {
    this.clearReconnectTimer();
    this.callbacks.onReconnecting?.(false);
    const socket = this.socket;
    const connected = this.connected;
    if (socket && connected && !this.disabledByServer) {
      await new Promise<void>((resolve: () => void): void => {
        const timer = setTimeout((): void => {
          this.commitResolver = undefined;
          resolve();
        }, COMMIT_TIMEOUT_MS);
        this.commitResolver = (): void => {
          clearTimeout(timer);
          this.commitResolver = undefined;
          resolve();
        };
        void socket.send(JSON.stringify({ type: 'session.commit' })).catch((): void => {
          clearTimeout(timer);
          this.commitResolver = undefined;
          resolve();
        });
      });
    }
    await this.close();
  }

  async close(): Promise<void> {
    ++this.generation;
    this.resolveCommit();
    this.clearHeartbeat();
    this.clearReconnectTimer();
    this.connected = false;
    this.buffered = [];
    this.bufferedBytes = 0;
    await this.releaseSocket();
    this.callbacks.onReconnecting?.(false);
    this.callbacks.onAvailability(false);
  }

  private nextSegmentSequence(): number {
    let maxSeq = -1;
    for (const seg of this.segments) {
      if (seg.sequence > maxSeq) maxSeq = seg.sequence;
    }
    return maxSeq + 1;
  }

  private handleMessage(generation: number, raw: string): void {
    let message: XopcLiveServerMessage;
    try {
      message = JSON.parse(raw) as XopcLiveServerMessage;
    } catch (_error) {
      return;
    }
    if (message.type === 'ready') {
      this.connected = true;
      this.reconnectAttempt = 0;
      this.clearReconnectTimer();
      this.callbacks.onReconnecting?.(false);
      if (this.paused && this.socket) {
        void this.socket.send(JSON.stringify({ type: 'stream.pause' })).catch((): void => {});
      } else {
        this.flushBuffered();
      }
      this.startHeartbeat(generation);
      this.callbacks.onAvailability(true);
      return;
    }
    if (message.type === 'pong') {
      if (typeof message.confirmedAudioMs === 'number' && Number.isFinite(message.confirmedAudioMs)) {
        this.lastConfirmedAudioMs = Math.max(this.lastConfirmedAudioMs, message.confirmedAudioMs);
      }
      return;
    }
    if (message.type === 'transcript.interim') {
      this.interim = typeof message.text === 'string' ? message.text : '';
      this.callbacks.onTranscript(this.getCombinedTranscript(), this.getSegments(), this.interim);
      return;
    }
    if (message.type === 'transcript.final' && message.segment) {
      this.upsertSegment(message.segment);
      this.interim = '';
      this.callbacks.onTranscript(this.getCombinedTranscript(), this.getSegments(), '');
      return;
    }
    if (message.type === 'degraded') {
      this.interrupted = true;
      this.handleDisconnect(generation);
      return;
    }
    if (message.type === 'session.committed') {
      this.resolveCommit();
    }
  }

  private upsertSegment(segment: XopcNoteRecordingSegment): void {
    const cleanText = (segment.text ?? '').trim();
    if (!cleanText) return;
    const normalized: XopcNoteRecordingSegment = {
      sequence: segment.sequence,
      startedAtMs: Math.max(0, Math.round(segment.startedAtMs)),
      endedAtMs: Math.max(0, Math.round(segment.endedAtMs)),
      text: cleanText,
      speakerLabel: segment.speakerLabel,
    };
    this.lastConfirmedAudioMs = Math.max(this.lastConfirmedAudioMs, normalized.endedAtMs);
    const index = this.segments.findIndex((item: XopcNoteRecordingSegment): boolean => item.sequence === normalized.sequence);
    if (index >= 0) this.segments[index] = normalized;
    else {
      this.segments.push(normalized);
      this.segments.sort((a: XopcNoteRecordingSegment, b: XopcNoteRecordingSegment): number => a.sequence - b.sequence);
    }
  }

  private flushBuffered(): void {
    if (!this.socket || !this.connected) return;
    const pending = this.buffered;
    this.buffered = [];
    this.bufferedBytes = 0;
    for (const chunk of pending) {
      const frame = xopcEncodeLiveAudioFrame(NOTE_RECORDING_TRACK_MIX, chunk.audioOffsetMs, chunk.pcm);
      void this.socket.send(frame).catch((): void => {
        this.handleDisconnect(this.generation);
      });
    }
  }

  private startHeartbeat(generation: number): void {
    this.clearHeartbeat();
    this.heartbeatTimer = setInterval((): void => {
      if (generation !== this.generation || !this.connected || !this.socket) return;
      void this.socket.send(JSON.stringify({ type: 'ping', ts: Date.now() })).catch((): void => {
        this.handleDisconnect(generation);
      });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== -1) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = -1;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== -1) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = -1;
  }

  private handleDisconnect(generation: number): void {
    if (generation !== this.generation) return;
    this.connected = false;
    this.clearHeartbeat();
    this.resolveCommit();
    this.cleanupSocket();
    this.callbacks.onAvailability(false);
    if (this.disabledByServer || !this.noteId || !this.recordingId) {
      this.callbacks.onReconnecting?.(false);
      return;
    }
    this.interrupted = true;
    this.scheduleReconnect(generation);
  }

  private scheduleReconnect(generation: number): void {
    if (this.reconnectTimer !== -1 || generation !== this.generation || this.disabledByServer) return;
    this.reconnectAttempt += 1;
    const delayMs = Math.min(15000, 1000 * Math.pow(2, Math.min(this.reconnectAttempt - 1, 4)));
    this.callbacks.onReconnecting?.(true);
    this.reconnectTimer = setTimeout((): void => {
      this.reconnectTimer = -1;
      if (generation !== this.generation || this.disabledByServer) return;
      void this.connectOnce(generation);
    }, delayMs);
  }

  private resolveCommit(): void {
    const resolver = this.commitResolver;
    this.commitResolver = undefined;
    if (resolver) resolver();
  }

  private cleanupSocket(): void {
    void this.releaseSocket();
  }

  private async releaseSocket(): Promise<void> {
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    try {
      socket.off('open');
      socket.off('message');
      socket.off('close');
      socket.off('error');
    } catch (_error) {}
    try { await socket.close(); } catch (_error) {}
  }
}
