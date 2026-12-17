import { PcmFrameCapture, resamplePcm } from '@xopcai/composer-core/pcm-wav-recorder';
import {
  NOTE_RECORDING_LIVE_WS_PROTOCOL,
  type NoteRecordingSegment,
} from '@xopcai/gateway-contract';

import { apiUrl } from '@/lib/url';
import { issueNoteRecordingStreamTicket } from './note-recordings-api';

export type LiveAudioTrackId = 'mix' | 'mic' | 'system';

export interface LiveInterimEvent {
  utteranceId: string;
  track: LiveAudioTrackId;
  speakerLabel?: string;
  startedAtMs: number;
  text: string;
}

const TARGET_SAMPLE_RATE = 16_000;
const HEARTBEAT_INTERVAL_MS = 5_000;
const TRACK_BYTE: Record<LiveAudioTrackId, number> = { mix: 0, mic: 1, system: 2 };

function encodeLiveAudioBinaryFrame(
  track: LiveAudioTrackId,
  audioOffsetMs: number,
  pcm16: Int16Array,
): ArrayBuffer {
  const buffer = new ArrayBuffer(10 + pcm16.byteLength);
  const view = new DataView(buffer);
  view.setUint8(0, TRACK_BYTE[track]);
  view.setUint8(1, 1); // pcm_s16le
  view.setFloat64(2, audioOffsetMs, true);
  new Uint8Array(buffer, 10).set(new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength));
  return buffer;
}

function float32ToPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

function toWebSocketUrl(path: string): string {
  const resolved = new URL(apiUrl(path), window.location.origin);
  resolved.protocol = resolved.protocol === 'https:' ? 'wss:' : 'ws:';
  return resolved.toString();
}

export interface NoteRecordingLiveStreamClientOptions {
  noteId: string;
  recordingId: string;
  stream: MediaStream;
  micStream?: MediaStream;
  systemStream?: MediaStream;
  language?: string;
  resumeFromAudioMs?: number;
  nextSequence?: number;
  onInterim?: (event: LiveInterimEvent) => void;
  onSegment?: (segment: NoteRecordingSegment) => void;
  onStreamingAvailable?: (available: boolean) => void;
}

export class NoteRecordingLiveStreamClient {
  private ws: WebSocket | null = null;
  private captures: PcmFrameCapture[] = [];
  private stopped = false;
  private paused = false;
  private degraded = false;
  private audioOffsetMs = 0;
  private nextSequence = 0;
  private heartbeatTimer: number | null = null;
  private readonly tracks: LiveAudioTrackId[];

  constructor(private readonly options: NoteRecordingLiveStreamClientOptions) {
    this.tracks = options.micStream && options.systemStream ? ['mic', 'system'] : ['mix'];
    if (typeof options.resumeFromAudioMs === 'number' && Number.isFinite(options.resumeFromAudioMs)) {
      this.audioOffsetMs = Math.max(0, options.resumeFromAudioMs);
    }
    if (typeof options.nextSequence === 'number' && Number.isInteger(options.nextSequence)) {
      this.nextSequence = Math.max(0, options.nextSequence);
    }
  }

  async start(): Promise<boolean> {
    if (this.stopped) return false;
    try {
      const issued = await issueNoteRecordingStreamTicket(
        this.options.noteId,
        this.options.recordingId,
        this.options.language ? { language: this.options.language } : {},
      );
      if (this.stopped || !issued.capabilities.streaming) {
        this.options.onStreamingAvailable?.(false);
        return false;
      }

      const wsUrl = toWebSocketUrl(issued.wsPath);
      const ws = new WebSocket(wsUrl, [NOTE_RECORDING_LIVE_WS_PROTOCOL, issued.ticket]);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      const opened = await new Promise<boolean>((resolve) => {
        const timeout = window.setTimeout(() => resolve(false), 6_000);
        ws.addEventListener('open', () => {
          window.clearTimeout(timeout);
          resolve(true);
        }, { once: true });
        ws.addEventListener('error', () => {
          window.clearTimeout(timeout);
          resolve(false);
        }, { once: true });
        ws.addEventListener('close', () => {
          window.clearTimeout(timeout);
          resolve(false);
        }, { once: true });
      });

      if (!opened || this.stopped) {
        this.closeSocket();
        this.options.onStreamingAvailable?.(false);
        return false;
      }

      ws.addEventListener('message', (event) => this.handleMessage(event.data));
      ws.addEventListener('close', () => {
        this.degraded = true;
        this.clearHeartbeat();
        const activeCaptures = this.captures;
        this.captures = [];
        for (const cap of activeCaptures) {
          void cap.stop().catch(() => undefined);
        }
        if (!this.stopped) {
          this.options.onStreamingAvailable?.(false);
        }
      });

      this.sendJson({
        type: 'session.start',
        tracks: this.tracks,
        ...(this.options.language ? { language: this.options.language } : {}),
        nextSequence: this.nextSequence,
        ...(this.audioOffsetMs > 0 ? { resumeFromAudioMs: this.audioOffsetMs } : {}),
      });

      await this.startPcmCaptures();
      if (this.stopped || this.degraded) {
        this.stopAllCaptures();
        this.closeSocket();
        return false;
      }
      this.startHeartbeat();
      return true;
    } catch {
      this.clearHeartbeat();
      this.stopAllCaptures();
      this.closeSocket();
      this.options.onStreamingAvailable?.(false);
      return false;
    }
  }

  pause(): void {
    this.paused = true;
    for (const cap of this.captures) cap.pause();
    this.sendJson({ type: 'stream.pause' });
  }

  resume(timelineOffsetMs?: number): void {
    this.paused = false;
    if (timelineOffsetMs !== undefined) {
      this.audioOffsetMs = Math.max(this.audioOffsetMs, timelineOffsetMs);
    }
    for (const cap of this.captures) cap.resume();
    this.sendJson({ type: 'stream.resume', timelineOffsetMs: this.audioOffsetMs });
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.clearHeartbeat();
    for (const cap of this.captures) {
      try { await cap.stop(); } catch { /* ignore */ }
    }
    this.captures = [];

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1_500);
        this.ws?.addEventListener('close', () => {
          window.clearTimeout(timer);
          resolve();
        }, { once: true });
        this.sendJson({ type: 'session.commit' });
      });
    }
    this.closeSocket();
  }

  private stopAllCaptures(): void {
    const active = this.captures;
    this.captures = [];
    for (const cap of active) {
      void cap.stop().catch(() => undefined);
    }
  }

  private async startPcmCaptures(): Promise<void> {
    const entries: Array<{ track: LiveAudioTrackId; stream: MediaStream }> =
      this.options.micStream && this.options.systemStream
        ? [
            { track: 'mic', stream: this.options.micStream },
            { track: 'system', stream: this.options.systemStream },
          ]
        : [{ track: 'mix', stream: this.options.stream }];

    for (const entry of entries) {
      if (this.stopped) return;
      let captureRef: PcmFrameCapture | undefined;
      const capture = await PcmFrameCapture.start(entry.stream, {
        frameDurationMs: 100,
        onSamples: (samples: Float32Array) => {
          if (this.stopped || this.paused) return;
          const sampleRate = captureRef?.sampleRate ?? TARGET_SAMPLE_RATE;
          const resampled = sampleRate === TARGET_SAMPLE_RATE
            ? samples
            : resamplePcm(samples, sampleRate, TARGET_SAMPLE_RATE);
          const pcm16 = float32ToPcm16(resampled);
          const durationMs = (pcm16.length / TARGET_SAMPLE_RATE) * 1_000;
          const offset = this.audioOffsetMs;
          if (entry.track === this.tracks[0]) {
            this.audioOffsetMs += durationMs;
          }
          // The gateway buffers initial frames while opening the upstream session.
          if (!this.degraded && this.ws?.readyState === WebSocket.OPEN) {
            try {
              this.ws.send(encodeLiveAudioBinaryFrame(entry.track, offset, pcm16));
            } catch { /* ignore transient send failure */ }
          }
        },
      });
      if (this.stopped) {
        void capture.stop().catch(() => undefined);
        return;
      }
      captureRef = capture;
      this.captures.push(capture);
    }
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg.type === 'ready') {
      if (!this.stopped && !this.degraded) this.options.onStreamingAvailable?.(true);
      return;
    }
    if (msg.type === 'degraded') {
      this.degraded = true;
      this.clearHeartbeat();
      this.stopAllCaptures();
      this.options.onStreamingAvailable?.(false);
      this.closeSocket();
      return;
    }
    if (msg.type === 'transcript.interim' && typeof msg.text === 'string') {
      this.options.onInterim?.({
        utteranceId: String(msg.utteranceId ?? ''),
        track: (msg.track as LiveAudioTrackId) ?? 'mix',
        ...(typeof msg.speakerLabel === 'string' ? { speakerLabel: msg.speakerLabel } : {}),
        startedAtMs: typeof msg.startedAtMs === 'number' ? msg.startedAtMs : 0,
        text: msg.text,
      });
      return;
    }
    if (msg.type === 'transcript.final' && msg.segment && typeof msg.segment === 'object') {
      const seg = msg.segment as NoteRecordingSegment;
      this.nextSequence = Math.max(this.nextSequence, seg.sequence + 1);
      this.options.onSegment?.(seg);
    }
  }

  private sendJson(payload: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(payload));
      } catch { /* ignore */ }
    }
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      this.sendJson({ type: 'ping', ts: Date.now() });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private closeSocket(): void {
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
    }
  }
}
